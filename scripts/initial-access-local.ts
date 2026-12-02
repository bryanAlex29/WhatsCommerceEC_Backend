/** Known-local private overlay and explicit launchers. Never prints or copies existing credentials. */
import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'dotenv';
import { Client } from 'pg';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { validateEnvironment } from '../src/config/environment.js';
import { recoveryConfig } from './recovery-config.js';
import { platformProfile, backupAndRestore } from './companies-local.js';
import { gate, loadProfiles } from './auth-local-core.js';
import { verifyInitialReceipt } from './initial-access-dev.js';
import { validateSource, profileFiles } from './recovery-dev-preflight.js';
import { startInitialAccessWorker } from './initial-access-worker.js';

export async function initialConfig(source:string, setup=false, gmail=false) {
  validateSource(source);
  const file='.env.initial-access-dev'; const path=resolve(source,file);
  const git=(args:string[]) => execFileSync('git',args,{ cwd:source,encoding:'utf8',stdio:['ignore','pipe','pipe'] }).trim();
  gate(git(['check-ignore','--',file])===file && !git(['ls-files','--',file]));
  const profiles=loadProfiles(source); const client=new Client({ connectionString:profiles.admin.AUTH_DEV_ADMIN_URL,connectionTimeoutMillis:5000 });
  try { await client.connect(); await verifyInitialReceipt(client); } finally { await client.end().catch(() => undefined); }
  if (!existsSync(path)) {
    gate(setup && process.platform==='win32');
    writeFileSync(path,'',{ flag:'wx',mode:0o600 });
    const sid=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command','[Security.Principal.WindowsIdentity]::GetCurrent().User.Value'],{ encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000 }).trim();
    gate(/^S-1-[0-9-]+$/.test(sid));
    execFileSync('icacls.exe',[path,'/inheritance:r','/grant:r',`*${sid}:F`,'*S-1-5-18:F'],{ stdio:['ignore','pipe','pipe'],timeout:30000 });
    writeFileSync(path,`INITIAL_ACCESS_ENABLED=true\nINITIAL_ACCESS_ENCRYPTION_KEY=${randomBytes(32).toString('base64url')}\n`,{ mode:0o600 });
  }
  gate(lstatSync(path).isFile() && !lstatSync(path).isSymbolicLink());
  const overlay=parse(readFileSync(path)); gate(Object.keys(overlay).sort().join()==='INITIAL_ACCESS_ENABLED,INITIAL_ACCESS_ENCRYPTION_KEY');
  const { config:recovery }=recoveryConfig(source,gmail);
  return validateEnvironment({ ...recovery,CORS_ORIGINS:recovery.CORS_ORIGINS.join(','),
    ...platformProfile(readFileSync(resolve(source,'.env.companies-dev'),'utf8')),...overlay,CATALOG_ENABLED:'true',PORT:'3000' });
}
async function main() {
  const [flag,source,...extra]=process.argv.slice(2); gate(source && !extra.length && ['--setup','--check','--api','--worker','--verify-mail','--backup'].includes(flag ?? ''));
  const config=await initialConfig(resolve(source),flag==='--setup',flag==='--worker' || flag==='--verify-mail');
  gate(config.INITIAL_ACCESS_ENABLED && config.CATALOG_ENABLED);
  if (flag==='--setup' || flag==='--check') { console.log('INITIAL_ACCESS_LOCAL_CONFIG_OK receiptVerified=true privateKeySeparate=true noMailSent=true'); return; }
  if (flag==='--backup') {
    const profiles=loadProfiles(resolve(source));const client=new Client({ connectionString:profiles.admin.AUTH_DEV_ADMIN_URL,connectionTimeoutMillis:5000 });
    try { await client.connect();const backup=await backupAndRestore(client,{ profileRoot:resolve(source),profileFiles });
      console.log(`INITIAL_ACCESS_ACTIVE_BACKUP_OK encryptedFolder=${backup.folder}; includesPrivateOverlay=true restored=true`);
    } finally { await client.end().catch(() => undefined); } return;
  }
  if (flag==='--verify-mail') {
    if (config.RECOVERY_MAIL_TRANSPORT==='gmail-api') {
      const { GmailApiMailer }=await import('../src/modules/auth/gmail-api-mailer.js');
      await new GmailApiMailer({ sender:config.SMTP_USER!,clientId:config.GMAIL_OAUTH_CLIENT_ID!,clientSecret:config.GMAIL_OAUTH_CLIENT_SECRET!,refreshToken:config.GMAIL_OAUTH_REFRESH_TOKEN! }).verify();
    } else {
      const { default:nodemailer }=await import('nodemailer');
      const smtp=nodemailer.createTransport({ host:'smtp.gmail.com',port:465,secure:true,auth:{ user:config.SMTP_USER!,pass:config.SMTP_APP_PASSWORD! },
        tls:{ minVersion:'TLSv1.2',rejectUnauthorized:true },connectionTimeout:10000,greetingTimeout:10000,socketTimeout:20000,logger:false,debug:false });
      try { await smtp.verify(); } finally { smtp.close(); }
    }
    console.log(`INITIAL_MAIL_AUTH_VERIFIED transport=${config.RECOVERY_MAIL_TRANSPORT}; noMailSent=true; no confirma recepción.`); return;
  }
  if (flag==='--worker') { await startInitialAccessWorker(config); return; }
  const root=fileURLToPath(new URL('../dist/',import.meta.url)); const compiled=(file:string) => import(pathToFileURL(resolve(root,file)).href);
  const [{ AuthModule },{ CompaniesModule },{ CatalogModule },{ HealthModule },{ configureApp }]=await Promise.all([
    compiled('modules/auth/auth.module.js'),compiled('modules/companies/companies.module.js'),compiled('modules/catalog/catalog.module.js'),compiled('modules/health/health.module.js'),compiled('configure-app.js')]);
  class DevModule {}
  Module({ imports:[ConfigModule.forRoot({ isGlobal:true,ignoreEnvFile:true,ignoreEnvVars:true,skipProcessEnv:true,load:[() => config] }),HealthModule,AuthModule,CompaniesModule,CatalogModule] })(DevModule);
  const app=await NestFactory.create(DevModule,{ logger:false,bodyParser:false,abortOnError:false }); app.enableShutdownHooks();
  try { configureApp(app); await app.listen(config.PORT,'0.0.0.0'); }
  catch (error) { await app.close().catch(() => undefined); throw error; }
  console.log('INITIAL_ACCESS_API_STARTED port=3000 invitations=false catalogue=true');
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main().catch(() => { console.error('INITIAL_ACCESS_LOCAL_BLOCKED; no detalles privados ni reintentos automáticos.'); process.exitCode=1; });
}
