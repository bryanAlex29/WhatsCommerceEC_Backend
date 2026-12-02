/** Explicit catalogue DEV launcher. Existing profiles unchanged; verify DB receipt before listening. */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { recoveryConfig } from './recovery-config.js';
import { platformProfile } from './companies-local.js';
import { gate } from './auth-local-core.js';
import { validateEnvironment } from '../src/config/environment.js';
import { validateSource } from './recovery-dev-preflight.js';
import { verifyCatalogDev } from './catalog-dev.js';

async function launch(): Promise<void> {
  const [flag, source, port, ...extra] = process.argv.slice(2);
  gate(source && !extra.length && ['--check', '--serve'].includes(flag ?? '') && ['3000', '3001'].includes(port ?? ''));
  const profileRoot = resolve(source); validateSource(profileRoot);
  const { config: recovery } = recoveryConfig(profileRoot, false);
  const config = validateEnvironment({ ...recovery, CORS_ORIGINS: recovery.CORS_ORIGINS.join(','),
    ...platformProfile(readFileSync(resolve(profileRoot, '.env.companies-dev'), 'utf8')),
    INVITATIONS_ENABLED: 'false', CATALOG_ENABLED: 'true', PORT: port });
  gate(config.NODE_ENV === 'development' && config.AUTH_ENABLED && config.RECOVERY_ENABLED && config.COMPANIES_ENABLED
    && config.CATALOG_ENABLED && config.RECOVERY_MAIL_TRANSPORT === 'smtp');
  await verifyCatalogDev(profileRoot);
  if (flag === '--check') { console.log('CATALOG_API_CONFIG_OK catalogReceiptVerified=true smtpPreserved=true profilesNotCopied=true'); return; }
  const root = fileURLToPath(new URL('../dist/', import.meta.url));
  const compiled = (file: string) => import(pathToFileURL(resolve(root, file)).href);
  const [{ AuthModule }, { CompaniesModule }, { CatalogModule }, { HealthModule }, { configureApp }] = await Promise.all([
    compiled('modules/auth/auth.module.js'), compiled('modules/companies/companies.module.js'), compiled('modules/catalog/catalog.module.js'),
    compiled('modules/health/health.module.js'), compiled('configure-app.js')]);
  class DevModule {}
  Module({ imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, ignoreEnvVars: true, skipProcessEnv: true, load: [() => config] }),
    HealthModule, AuthModule, CompaniesModule, CatalogModule] })(DevModule);
  const app = await NestFactory.create(DevModule, { logger: false, bodyParser: false, abortOnError: false });
  app.enableShutdownHooks();
  try { configureApp(app); await app.listen(config.PORT, config.PORT === 3001 ? '127.0.0.1' : '0.0.0.0'); }
  catch (error) { await app.close().catch(() => undefined); throw error; }
  console.log(`CATALOG_API_DEV_STARTED port=${config.PORT} invitations=false smtpPreserved=true profilesNotCopied=true`);
}
await launch().catch(() => { console.error('CATALOG_API_DEV_FAILED; sin detalles privados.'); process.exitCode = 1; });
