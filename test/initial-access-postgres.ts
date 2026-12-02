/** Real PG17/Prisma/Argon2, NEW disposable container. No DEV profiles or email. */
import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { PrismaInitialAccessPort, PrismaInitialAccessDeliveryPort } from '../src/modules/initial-access/persistence.js';
import { InitialAccessCrypto } from '../src/modules/initial-access/crypto.js';
import { hashPassword, verifyPassword, type Principal } from '../src/modules/auth/crypto.js';
import type { PreparedAccess } from '../src/modules/initial-access/ports.js';
import { applyInitialTransaction, verifyInitialReceipt } from '../scripts/initial-access-dev.js';

const name = `wc-initial-test-${randomUUID().slice(0, 8)}`;
const password = randomBytes(32).toString('base64url');
const runtimePassword = randomBytes(32).toString('base64url');
const pools: Pool[] = []; const clients: PrismaClient[] = [];
let started = false; let step = 'start'; let checks = 0;
let app: INestApplication | undefined;
const check = (condition: unknown, label: string) => { step = label; assert.ok(condition); checks++; };
async function rejected(work: Promise<unknown>, code: string) {
  step = `reject_${code}`;
  await assert.rejects(work, (error: unknown) => {
    const actual = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (actual !== code && typeof actual === 'string' && /^[A-Z_]{3,60}$/.test(actual)) console.error(`EXPECTED=${code} ACTUAL=${actual}`);
    return actual === code;
  }); checks++;
}
try {
  execFileSync('docker', ['run', '--rm', '-d', '--name', name, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_PASSWORD', 'postgres:17-alpine'],
    { env: { ...process.env, POSTGRES_PASSWORD: password }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 }); started = true;
  const binding = execFileSync('docker', ['port', name, '5432/tcp'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const match = /^127\.0\.0\.1:(\d+)$/.exec(binding); assert.ok(match);
  const options = { host: '127.0.0.1', port: Number(match[1]), database: 'postgres', password, connectionTimeoutMillis: 3000 };
  const admin = new Pool({ ...options, user: 'postgres', max: 5 }); pools.push(admin);
  let ready = false;
  for (let i = 0; i < 60; i++) { try { await admin.query('SELECT 1'); ready = true; break; } catch { await setTimeout(250); } } assert.ok(ready);
  for (const file of ['000_roles.sql','001_schema.sql','002_constraints.sql','003_rls.sql','004_auth_context.sql','005_password_recovery.sql',
    '006_companies.sql','008_recovery_steps.sql','009_catalog_schema.sql','010_catalog_access.sql']) {
    step = file; await admin.query(readFileSync(new URL(`../prisma/sql/${file}`, import.meta.url), 'utf8'));
  }
  // Incompatible legacy links must block the entire increment, not be silently removed.
  step = 'legacy_multicompany_guard';
  const legacyUser = randomUUID(); const legacyCompanies = [randomUUID(),randomUUID()]; const legacyLinks = [randomUUID(),randomUUID()];
  await admin.query(`INSERT INTO app_private.app_user(id,email_normalized,password_hash) VALUES($1,'legacy@example.test','$argon2id$v=19$synthetic-only')`, [legacyUser]);
  for (let i = 0; i < 2; i++) {
    await admin.query(`INSERT INTO app_private.company(id,trade_name,legal_name,ruc,tax_address,contact_email,contact_phone)
      VALUES($1,'Synthetic legacy','Synthetic legacy',$2,'Synthetic only','legacy-contact@example.test','+593999999999')`, [legacyCompanies[i],`800000000000${i}`]);
    await admin.query(`INSERT INTO app_private.membership(id,user_id,company_id,role) VALUES($1,$2,$3,'SELLER')`, [legacyLinks[i],legacyUser,legacyCompanies[i]]);
  }
  const migration = readFileSync(new URL('../prisma/sql/011_initial_access.sql', import.meta.url), 'utf8');
  const migrationClient = await admin.connect();
  try { await assert.rejects(migrationClient.query(migration)); checks++; }
  finally { await migrationClient.query('ROLLBACK'); migrationClient.release(); }
  check((await admin.query('SELECT count(*)::int n FROM app_private.membership WHERE user_id=$1', [legacyUser])).rows[0].n === 2,'legacy_links_preserved_on_migration_failure');
  check((await admin.query(`SELECT NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='wc_initial_access_owner')
    AND to_regclass('app_private.initial_access_subject') IS NULL ok`)).rows[0].ok,'failed_migration_rolls_back_role_and_tables');
  // Only undo the extra link we just created in this NEW disposable DB, never DEV.
  await admin.query('DELETE FROM app_private.membership WHERE id=$1', [legacyLinks[1]]);
  await admin.query('CREATE SCHEMA wc_ops; REVOKE ALL ON SCHEMA wc_ops FROM PUBLIC');
  const applyClient = await admin.connect();
  try {
    let reached=false;
    await assert.rejects(applyInitialTransaction(applyClient,() => { reached=true; throw new Error('SYNTHETIC_PRECOMMIT'); }));
    check(reached,'initial_apply_reaches_precommit');
    check((await applyClient.query(`SELECT to_regclass('wc_ops.initial_access_receipt') IS NULL AND to_regclass('app_private.initial_access_subject') IS NULL ok`)).rows[0].ok,'initial_apply_receipt_and_schema_rollback');
    await applyInitialTransaction(applyClient); await verifyInitialReceipt(applyClient);
    await assert.rejects(applyInitialTransaction(applyClient)); checks++;
  } finally { applyClient.release(); }
  function runtime(pool: Pool) {
    const client = new PrismaClient({ adapter: new PrismaPg(pool, { schema: 'app_private', onConnectionError: () => {}, onPoolError: () => {} }), log: [], errorFormat: 'minimal' });
    clients.push(client); return client;
  }
  const runtimePools: Record<string, Pool> = {}; const runtimes: Record<string, PrismaClient> = {};
  for (const role of ['wc_platform','wc_identity','wc_tenant','wc_delivery']) {
    await admin.query(`ALTER ROLE ${role} LOGIN PASSWORD '${runtimePassword}'`);
    const pool = new Pool({ ...options, user: role, password: runtimePassword, max: 4 }); pools.push(pool); runtimePools[role] = pool; runtimes[role] = runtime(pool);
  }
  const port = new PrismaInitialAccessPort(runtimes.wc_platform!, runtimes.wc_identity!);
  const crypto = new InitialAccessCrypto(randomBytes(32));
  const temporary = crypto.password(); const phc = await hashPassword(temporary); const finalPhc = await hashPassword('SyntheticDefinitiva!');
  async function identity(email: string, platform = false): Promise<Principal> {
    const userId = randomUUID(); const sessionId = randomUUID(); const conn = await admin.connect();
    try {
      await conn.query('BEGIN');
      await conn.query('INSERT INTO app_private.app_user(id,email_normalized,password_hash) VALUES($1,$2,$3)', [userId,email,phc]);
      if (platform) await conn.query('INSERT INTO app_private.platform_admin(user_id) VALUES($1)', [userId]);
      await conn.query(`INSERT INTO app_private.app_session(id,user_id,absolute_expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`, [sessionId,userId]);
      await conn.query('INSERT INTO app_private.refresh_token_history(id,session_id,generation,token_hash,issued_at) VALUES($1,$2,1,$3,clock_timestamp())', [randomUUID(),sessionId,randomBytes(32)]);
      await conn.query('COMMIT');
    } catch (error) { await conn.query('ROLLBACK'); throw error; } finally { conn.release(); }
    return { userId,sessionId };
  }
  let companyNumber = 0;
  async function company(): Promise<string> {
    const id = randomUUID();
    await admin.query(`INSERT INTO app_private.company(id,trade_name,legal_name,ruc,tax_address,contact_email,contact_phone)
      VALUES($1,'Synthetic initial','Synthetic initial',$2,'Synthetic only','contact@example.test','+593999999999')`, [id,`900000${String(++companyNumber).padStart(7,'0')}`]);
    return id;
  }
  function input(email: string): PreparedAccess {
    const accessId = randomUUID(); return { accessId,email,passwordHash: phc,sealedMail: crypto.seal(accessId,email,temporary) };
  }
  async function state(cid: string) { return (await admin.query('SELECT status,activated_at FROM app_private.company WHERE id=$1', [cid])).rows[0]; }
  async function age(cid: string, interval = '2 minutes') {
    await admin.query(`UPDATE app_private.initial_access_emission SET issued_at=issued_at-$2::interval,expires_at=expires_at-$2::interval WHERE company_id=$1`, [cid,interval]);
  }
  async function countUser(email: string) { return Number((await admin.query('SELECT count(*) n FROM app_private.app_user WHERE email_normalized=$1', [email])).rows[0].n); }
  const platform = await identity('platform@example.test', true); const seller = await identity('seller@example.test');
  const cid = await company(); const email = 'initial-a@example.test'; const first = input(email);
  step = 'unauthorized';
  await rejected(port.prepare(seller,cid,first,false),'FORBIDDEN');
  check((await admin.query('SELECT count(*)::int n FROM app_private.initial_access_subject')).rows[0].n === 0,'forbidden_no_reservation');
  await rejected(port.prepare(platform,randomUUID(),first,false),'RESOURCE_NOT_FOUND');
  const existing = input('seller@example.test');
  await rejected(port.prepare(platform,cid,existing,false),'ACCESS_EMAIL_ALREADY_USED');
  check(await countUser('seller@example.test') === 1,'existing_account_unchanged');
  const receipt = await port.prepare(platform,cid,first,false);
  check(receipt.accessId === first.accessId && Math.abs(Date.parse(receipt.expiresAt)-Date.now()-86400000)<10000,'receipt_24h');
  check((await state(cid)).status === 'PENDING_ACTIVATION' && await countUser(email) === 0,'prepare_not_activate_or_create_user');
  await rejected(port.prepare(platform,cid,input(email),false),'INITIAL_ACCESS_EXISTS');
  await rejected(port.prepare(platform,cid,input(email),true),'RATE_LIMITED');
  const revoked = await identity('revoked@example.test',true);
  await admin.query('UPDATE app_private.app_session SET revoked_at=clock_timestamp() WHERE id=$1', [revoked.sessionId]);
  await rejected(port.prepare(revoked,cid,input(email),true),'SESSION_REVOKED');
  const sealed = (await admin.query('SELECT encode(encrypted_payload,\'hex\') payload FROM app_private.initial_access_emission WHERE id=$1', [first.accessId])).rows[0];
  check(sealed.payload === first.sealedMail.payload && !sealed.payload.includes(temporary),'durable_ciphertext_only');
  for (const role of Object.keys(runtimePools)) {
    step = `direct_tables_${role}`;
    await assert.rejects(runtimePools[role]!.query('SELECT * FROM app_private.initial_access_subject')); checks++;
    await assert.rejects(runtimePools[role]!.query('SELECT * FROM app_private.initial_access_emission')); checks++;
  }
  step = 'roles_execute';
  await assert.rejects(runtimePools.wc_platform!.query(`SELECT app_api.initial_credential('initial-a@example.test')`)); checks++;
  await assert.rejects(runtimePools.wc_identity!.query(`SELECT app_api.initial_prepare(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,false)`)); checks++;
  await assert.rejects(runtimePools.wc_identity!.query(`SELECT app_api.initial_credential('initial-a@example.test')`)); checks++;
  const credential = await port.credential(email); assert.ok(credential);
  check(credential.accessId === first.accessId && await verifyPassword(credential.passwordHash,temporary),'real_credential_hash');
  const grant = crypto.changeHash(crypto.changeToken());
  check(await port.consume(email,{ ...credential,passwordHash: finalPhc },grant) === null,'changed_expected_hash_rejected_without_consuming');
  const consumed = await Promise.all([port.consume(email,credential,grant),port.consume(email,credential,grant)]);
  check(consumed.filter(Boolean).length === 1,'concurrent_consume_once');
  check(await port.credential(email) === null && (await state(cid)).status === 'PENDING_ACTIVATION','consumed_not_commercial');
  const expiry = consumed.find(Boolean)!.expiresAt;
  check(Date.parse(expiry)<=Date.now()+900000 && Date.parse(expiry)>Date.now()+890000,'grant_15min');
  check(!await port.complete(email,crypto.changeHash(crypto.changeToken()),finalPhc),'wrong_grant_rejected');
  check(!await port.complete('initial-other@example.test',grant,finalPhc),'wrong_email_rejected');
  const finished = await Promise.all([port.complete(email,grant,finalPhc),port.complete(email,grant,finalPhc)]);
  check(finished.filter(Boolean).length === 1,'concurrent_complete_once');
  const saved = (await admin.query(`SELECT u.id,u.password_hash,m.role,m.company_id FROM app_private.app_user u JOIN app_private.membership m ON m.user_id=u.id WHERE u.email_normalized=$1`, [email])).rows;
  check(saved.length === 1 && saved[0].role === 'COMPANY_ADMIN' && saved[0].company_id === cid && await verifyPassword(saved[0].password_hash,'SyntheticDefinitiva!'),'identity_membership_final_password');
  check((await state(cid)).status === 'ACTIVE' && (await state(cid)).activated_at !== null,'atomic_activation');
  check((await admin.query('SELECT count(*)::int n FROM app_private.app_session WHERE user_id=$1', [saved[0].id])).rows[0].n === 0,'no_auto_session');
  const secondCompany = await company();
  await assert.rejects(admin.query(`INSERT INTO app_private.membership(id,user_id,company_id,role) VALUES($1,$2,$3,'SELLER')`, [randomUUID(),saved[0].id,secondCompany])); checks++;
  await rejected(port.prepare(platform,secondCompany,input(email),false),'ACCESS_EMAIL_ALREADY_USED');

  step = 'email_race';
  const raceEmail = 'race@example.test'; const raceA = await company(); const raceB = await company();
  const race = await Promise.allSettled([port.prepare(platform,raceA,input(raceEmail),false),port.prepare(platform,raceB,input(raceEmail),false)]);
  check(race.filter(r => r.status === 'fulfilled').length === 1,'email_one_company_concurrent');
  await assert.rejects(admin.query('INSERT INTO app_private.app_user(id,email_normalized,password_hash) VALUES($1,$2,$3)', [randomUUID(),raceEmail,phc])); checks++;
  check(await countUser(raceEmail) === 0,'reserved_email_cannot_be_claimed');
  await assert.rejects(admin.query('UPDATE app_private.app_user SET email_normalized=$1 WHERE id=$2', [raceEmail,seller.userId])); checks++;

  const resendCid = await company(); const resendEmail = 'resend@example.test'; const old = input(resendEmail);
  await port.prepare(platform,resendCid,old,false); const oldCredential = await port.credential(resendEmail); assert.ok(oldCredential);
  const oldGrant = crypto.changeHash(crypto.changeToken()); await port.consume(resendEmail,oldCredential,oldGrant);
  await age(resendCid); const next = input(resendEmail); await port.prepare(platform,resendCid,next,true);
  check(await port.consume(resendEmail,oldCredential,oldGrant) === null && !await port.complete(resendEmail,oldGrant,finalPhc),'resend_invalidates_password_and_grant');
  await age(resendCid); await port.prepare(platform,resendCid,input(resendEmail),true); await age(resendCid);
  await rejected(port.prepare(platform,resendCid,input(resendEmail),true),'RATE_LIMITED');
  check((await admin.query('SELECT count(*)::int n FROM app_private.initial_access_emission WHERE company_id=$1 AND invalidated_at IS NULL', [resendCid])).rows[0].n === 1,'one_current_after_resends');
  const concurrentCid = await company(); const concurrentEmail = 'concurrent-resend@example.test';
  await port.prepare(platform,concurrentCid,input(concurrentEmail),false); await age(concurrentCid);
  const concurrentResends = await Promise.allSettled([port.prepare(platform,concurrentCid,input(concurrentEmail),true),port.prepare(platform,concurrentCid,input(concurrentEmail),true)]);
  check(concurrentResends.filter(r => r.status === 'fulfilled').length === 1,'concurrent_resend_only_one_emission');
  check((await admin.query('SELECT count(*)::int n FROM app_private.initial_access_emission WHERE company_id=$1', [concurrentCid])).rows[0].n === 2,'concurrent_resend_quota_atomic');

  const suspendedCid = await company(); const suspendedEmail = 'suspend@example.test';
  await port.prepare(platform,suspendedCid,input(suspendedEmail),false); const sc = await port.credential(suspendedEmail); assert.ok(sc);
  await admin.query(`UPDATE app_private.company SET status='SUSPENDED' WHERE id=$1`, [suspendedCid]);
  check(await port.credential(suspendedEmail) === null && await port.consume(suspendedEmail,sc,grant) === null,'suspended_no_login');
  await rejected(port.prepare(platform,suspendedCid,input(suspendedEmail),true),'INITIAL_COMPANY_STATE');
  await admin.query(`UPDATE app_private.company SET status='PENDING_ACTIVATION' WHERE id=$1`, [suspendedCid]);
  await port.consume(suspendedEmail,sc,grant); await admin.query(`UPDATE app_private.company SET status='SUSPENDED' WHERE id=$1`, [suspendedCid]);
  check(!await port.complete(suspendedEmail,grant,finalPhc) && await countUser(suspendedEmail) === 0 && (await state(suspendedCid)).status === 'SUSPENDED','suspended_no_final_activation');

  const expiredCid = await company(); const expiredEmail = 'expired@example.test';
  await port.prepare(platform,expiredCid,input(expiredEmail),false); const ec = await port.credential(expiredEmail); assert.ok(ec);
  await age(expiredCid,'25 hours');
  check(await port.credential(expiredEmail) === null && await port.consume(expiredEmail,ec,grant) === null,'expired_temporary_rejected');
  const nearCid = await company(); const nearEmail = 'near@example.test';
  await port.prepare(platform,nearCid,input(nearEmail),false); await age(nearCid,'23 hours 59 minutes');
  const nc = await port.credential(nearEmail); assert.ok(nc); const nearGrant = await port.consume(nearEmail,nc,grant); assert.ok(nearGrant);
  check(Date.parse(nearGrant.expiresAt)<=Date.now()+60000,'grant_capped_by_original_expiry');
  await admin.query(`UPDATE app_private.initial_access_emission SET change_expires_at=clock_timestamp()-interval '1 second' WHERE company_id=$1`, [nearCid]);
  check(!await port.complete(nearEmail,grant,finalPhc) && await countUser(nearEmail) === 0,'expired_grant_rejected');

  step = 'rollback_completion';
  const rollbackCid = await company(); const rollbackEmail = 'rollback@example.test';
  await port.prepare(platform,rollbackCid,input(rollbackEmail),false); const rc = await port.credential(rollbackEmail); assert.ok(rc); await port.consume(rollbackEmail,rc,grant);
  await admin.query(`CREATE FUNCTION public.synthetic_reject_activation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$;
    CREATE TRIGGER synthetic_reject_activation BEFORE UPDATE ON app_private.company FOR EACH ROW EXECUTE FUNCTION public.synthetic_reject_activation()`);
  await rejected(port.complete(rollbackEmail,grant,finalPhc),'SERVICE_TEMPORARILY_UNAVAILABLE');
  check(await countUser(rollbackEmail) === 0 && (await state(rollbackCid)).status === 'PENDING_ACTIVATION','rollback_no_partial_user_membership_activation');
  await admin.query('DROP TRIGGER synthetic_reject_activation ON app_private.company; DROP FUNCTION public.synthetic_reject_activation()');
  check(await port.complete(rollbackEmail,grant,finalPhc),'rollback_preserves_grant_for_deliberate_retry');
  check((await admin.query(`SELECT bool_and(relrowsecurity AND relforcerowsecurity) ok FROM pg_class WHERE oid IN
    ('app_private.initial_access_subject'::regclass,'app_private.initial_access_emission'::regclass)`)).rows[0].ok,'force_rls_enabled');
  check((await admin.query(`SELECT NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls AND NOT rolinherit ok FROM pg_roles WHERE rolname='wc_initial_access_owner'`)).rows[0].ok,'owner_no_login_no_bypass');
  step = 'delivery';
  const delivery = new PrismaInitialAccessDeliveryPort(runtimes.wc_delivery!);
  const deliveryCid = await company(); const deliveryEmail = 'delivery@example.test'; const toDeliver = input(deliveryEmail);
  await port.prepare(platform,deliveryCid,toDeliver,false);
  check(await port.recipient(platform,deliveryCid) === deliveryEmail,'recipient_from_authorized_reservation');
  await rejected(port.recipient(seller,deliveryCid),'FORBIDDEN');
  check((await delivery.pending()).includes(toDeliver.accessId),'pending_reference_only');
  const lease = randomUUID();
  const claims = await Promise.all([delivery.claim(toDeliver.accessId,lease),delivery.claim(toDeliver.accessId,randomUUID())]);
  check(claims.filter(Boolean).length === 1,'delivery_claim_concurrent_once');
  const envelope = claims.find(Boolean)!;
  check(crypto.open(toDeliver.accessId,envelope).temporaryPassword === temporary,'delivery_decrypts_real_envelope');
  await delivery.finish(toDeliver.accessId,randomUUID(),true);
  check((await admin.query('SELECT state FROM app_private.initial_access_emission WHERE id=$1',[toDeliver.accessId])).rows[0].state === 'PROCESSING','wrong_lease_cannot_finish');
  const actualLease = (await admin.query('SELECT lease_id FROM app_private.initial_access_emission WHERE id=$1',[toDeliver.accessId])).rows[0].lease_id;
  await delivery.finish(toDeliver.accessId,actualLease,false);
  check((await admin.query('SELECT state FROM app_private.initial_access_emission WHERE id=$1',[toDeliver.accessId])).rows[0].state === 'RETRY_PENDING','delivery_retry_durable');
  await admin.query(`UPDATE app_private.initial_access_emission SET available_at=clock_timestamp()-interval '1 second' WHERE id=$1`,[toDeliver.accessId]);
  const retryLease = randomUUID(); assert.ok(await delivery.claim(toDeliver.accessId,retryLease));
  await delivery.finish(toDeliver.accessId,retryLease,true);
  check((await admin.query('SELECT state,encrypted_payload FROM app_private.initial_access_emission WHERE id=$1',[toDeliver.accessId])).rows[0].encrypted_payload === null,'accepted_scrubs_ciphertext');
  check((await state(deliveryCid)).status === 'PENDING_ACTIVATION' && await countUser(deliveryEmail) === 0,'delivery_never_activates');
  check(await delivery.claim(toDeliver.accessId,randomUUID()) === null,'accepted_not_resent');
  await age(deliveryCid); const deliveryReplacement = input(deliveryEmail); await port.prepare(platform,deliveryCid,deliveryReplacement,true);
  check(await delivery.claim(toDeliver.accessId,randomUUID()) === null,'obsolete_delivery_not_claimed');
  await age(deliveryCid,'25 hours'); check(await delivery.claim(deliveryReplacement.accessId,randomUUID()) === null,'expired_delivery_not_claimed');
  check((await admin.query('SELECT encrypted_payload,password_hash FROM app_private.initial_access_emission WHERE id=$1',[deliveryReplacement.accessId])).rows[0].password_hash === null,'expiry_scrubs_hash');
  const leaseCid = await company(); const leaseEmail = 'lease@example.test'; const leaseInput = input(leaseEmail);
  await port.prepare(platform,leaseCid,leaseInput,false);
  const oldLease = randomUUID(); assert.ok(await delivery.claim(leaseInput.accessId,oldLease));
  await admin.query(`UPDATE app_private.initial_access_emission SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1`,[leaseInput.accessId]);
  const replacementLease = randomUUID(); assert.ok(await delivery.claim(leaseInput.accessId,replacementLease));
  await delivery.finish(leaseInput.accessId,oldLease,true);
  check((await admin.query('SELECT lease_id FROM app_private.initial_access_emission WHERE id=$1',[leaseInput.accessId])).rows[0].lease_id === replacementLease,'stale_worker_cannot_finish_new_lease');
  await delivery.finish(leaseInput.accessId,replacementLease,false);
  await admin.query(`UPDATE app_private.initial_access_emission SET delivery_attempts=7,available_at=clock_timestamp()-interval '1 second' WHERE id=$1`,[leaseInput.accessId]);
  const lastLease = randomUUID(); assert.ok(await delivery.claim(leaseInput.accessId,lastLease)); await delivery.finish(leaseInput.accessId,lastLease,false);
  const failedDelivery = (await admin.query('SELECT state,encrypted_payload FROM app_private.initial_access_emission WHERE id=$1',[leaseInput.accessId])).rows[0];
  check(failedDelivery.state === 'FAILED' && failedDelivery.encrypted_payload === null,'exhausted_retries_scrub_secret');
  check(await delivery.claim(leaseInput.accessId,randomUUID()) === null,'no_ninth_delivery_attempt');
  step = 'http';
  // Use tsc output for Nest constructor metadata. All HTTP dependencies use that same module graph.
  const authModule = await import(new URL('../dist/modules/auth/auth.module.js',import.meta.url).href) as typeof import('../src/modules/auth/auth.module.js');
  const runtimeModule = await import(new URL('../dist/modules/auth/runtime.js',import.meta.url).href) as typeof import('../src/modules/auth/runtime.js');
  const authServiceModule = await import(new URL('../dist/modules/auth/auth.service.js',import.meta.url).href) as typeof import('../src/modules/auth/auth.service.js');
  const cryptoModule = await import(new URL('../dist/modules/auth/crypto.js',import.meta.url).href) as typeof import('../src/modules/auth/crypto.js');
  const identityModule = await import(new URL('../dist/modules/auth/persistence/adapters.js',import.meta.url).href) as typeof import('../src/modules/auth/persistence/adapters.js');
  const cursorModule = await import(new URL('../dist/modules/auth/cursor.js',import.meta.url).href) as typeof import('../src/modules/auth/cursor.js');
  const initialModule = await import(new URL('../dist/modules/initial-access/service.js',import.meta.url).href) as typeof import('../src/modules/initial-access/service.js');
  const portModule = await import(new URL('../dist/modules/initial-access/persistence.js',import.meta.url).href) as typeof import('../src/modules/initial-access/persistence.js');
  const initialCryptoModule = await import(new URL('../dist/modules/initial-access/crypto.js',import.meta.url).href) as typeof import('../src/modules/initial-access/crypto.js');
  const jsonModule = await import(new URL('../dist/modules/auth/strict-json.js',import.meta.url).href) as typeof import('../src/modules/auth/strict-json.js');
  const identityPort = new identityModule.PrismaIdentityPort(runtimes.wc_identity!,new cursorModule.CompanyCursor(randomBytes(32)));
  const jwt = new cryptoModule.AccessTokens(randomBytes(32));
  const charged: string[] = [];
  // Rate counter instrumentation, not a claim of real Redis validation in this runner.
  const limits = { async consume(scope: string) { charged.push(scope); },async checkLoginFailures() {} };
  const initialService = new initialModule.InitialAccessService(new portModule.PrismaInitialAccessPort(runtimes.wc_platform!,runtimes.wc_identity!),limits,
    new initialCryptoModule.InitialAccessCrypto(randomBytes(32)),phc);
  const authService = new authServiceModule.AuthService(identityPort,limits,jwt,phc);
  const nest = await Test.createTestingModule({ imports:[authModule.AuthModule] }).overrideProvider(runtimeModule.AuthRuntime).useValue({
    async ready() { return { service:authService,identity:identityPort,tenant:new identityModule.PrismaTenantPort(runtimes.wc_tenant!),initial:initialService }; },
  }).compile();
  app = nest.createNestApplication({ logger:false,bodyParser:false }); app.setGlobalPrefix('api'); app.use(jsonModule.authJsonMiddleware(true)); await app.init();
  const api = request(app.getHttpServer()); const bearer = await jwt.issue(platform);
  const httpCid = await company(); const httpEmail = 'http-initial@example.test';
  const issueHttp = await api.post(`/api/platform/companies/${httpCid}/initial-access`).set('Authorization',`Bearer ${bearer}`).send({ email:httpEmail }).timeout(5000);
  check(issueHttp.status === 202 && Object.keys(issueHttp.body).sort().join() === 'accessId,expiresAt','http_receipt_only');
  // Read the fixture's envelope via a freshly issued test access with the known crypto through port for login tests.
  const loginCid = await company(); const loginEmail = 'http-login@example.test'; await port.prepare(platform,loginCid,input(loginEmail),false);
  const previousCharges = charged.length;
  const loginHttp = await api.post('/api/auth/login').send({ email:loginEmail,password:temporary }).timeout(5000);
  check(loginHttp.status === 200 && loginHttp.body.action === 'CHANGE_INITIAL_PASSWORD' && !('accessToken' in loginHttp.body),'http_restricted_login_not_session');
  check(charged.slice(previousCharges).filter(scope => scope === 'login-ip').length === 1,'shared_login_quota_charged_once');
  const denied = await api.get('/api/auth/me').set('Authorization',`Bearer ${loginHttp.body.changeToken}`).timeout(5000);
  check(denied.status === 401,'http_initial_grant_not_jwt');
  const wrongBody = await api.post('/api/auth/initial-access/complete').send({ email:loginEmail,changeToken:loginHttp.body.changeToken,password:'SyntheticDefinitiva!',companyId:loginCid }).timeout(5000);
  check(wrongBody.status === 400,'http_unknown_fields_rejected');
  const duplicate = await api.post('/api/auth/initial-access/complete').type('json').send('{"email":"a@example.test","email":"b@example.test","changeToken":"x","password":"SyntheticDefinitiva!"}').timeout(5000);
  check(duplicate.status === 400,'http_duplicate_fields_rejected');
  const completeHttp = await api.post('/api/auth/initial-access/complete').send({ email:loginEmail,changeToken:loginHttp.body.changeToken,password:'SyntheticDefinitiva!' }).timeout(5000);
  check(completeHttp.status === 204 && (await state(loginCid)).status === 'ACTIVE','http_final_change_activation');
  const normalHttp = await api.post('/api/auth/login').send({ email:loginEmail,password:'SyntheticDefinitiva!' }).timeout(5000);
  check(normalHttp.status === 200 && typeof normalHttp.body.accessToken === 'string' && !('changeToken' in normalHttp.body),'http_next_login_normal');
  const repeated = await api.post('/api/auth/initial-access/complete').send({ email:loginEmail,changeToken:loginHttp.body.changeToken,password:'SyntheticOtra!' }).timeout(5000);
  check(repeated.status === 400,'http_grant_consumed_once');
  const resendHttp = await api.post(`/api/platform/companies/${httpCid}/initial-access/resend`).set('Authorization',`Bearer ${bearer}`).timeout(5000);
  check(resendHttp.status === 429 && Number(resendHttp.headers['retry-after']) > 0,'http_resend_quota_retry_after');
  await age(httpCid);
  const resentHttp = await api.post(`/api/platform/companies/${httpCid}/initial-access/resend`).set('Authorization',`Bearer ${bearer}`).timeout(5000);
  check(resentHttp.status === 202,'http_resend_recipient_server_owned');
  check((await state(httpCid)).status === 'PENDING_ACTIVATION','http_resend_not_activate');
  console.log(`INITIAL_ACCESS_POSTGRES_OK checks=${checks}; isolated PG17/Prisma, concurrency/expiry/roles/rollback, no DEV or SMTP.`);
} catch (error) {
  const sqlCode = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && /^[A-Z0-9]{5}$/.test(error.code) ? error.code : 'SANITIZED';
  console.error(`INITIAL_ACCESS_POSTGRES_FAILED step=${step} sqlCode=${sqlCode}`); process.exitCode = 1;
} finally {
  await app?.close().catch(() => undefined);
  for (const client of clients) await client.$disconnect().catch(() => undefined);
  for (const pool of pools) await pool.end().catch(() => undefined);
  if (started) execFileSync('docker', ['stop',name], { stdio:'ignore',timeout:30000 });
}
