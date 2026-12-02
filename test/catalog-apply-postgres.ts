/** Test the actual apply transaction and forced rollback in a NEW network-none PG17 container, never DEV. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { applyCatalogTransaction, verifyCatalogReceipt, catalogApplyPhase } from '../scripts/catalog-dev.js';
import { catalogInventory, classifyCatalog } from '../scripts/catalog-preflight.js';

const name = `wc-catalog-apply-${randomUUID().slice(0, 8)}`;
const password = randomBytes(32).toString('base64url');
let started = false; let client: Client | undefined; let step = 'start'; let count = 0;
const check = (condition: unknown, label: string) => { step = label; assert.ok(condition); count++; };
try {
  execFileSync('docker', ['run', '--rm', '-d', '--name', name, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_PASSWORD',
    '-e', 'POSTGRES_USER=wc_migrator_dev', 'postgres:17-alpine'], { env: { ...process.env, POSTGRES_PASSWORD: password }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 }); started = true;
  const binding = execFileSync('docker', ['port', name, '5432/tcp'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const match = /^127\.0\.0\.1:(\d+)$/.exec(binding); assert.ok(match);
  client = new Client({ host: '127.0.0.1', port: Number(match[1]), user: 'wc_migrator_dev', password, database: 'postgres', connectionTimeoutMillis: 3000 });
  let ready = false;
  // Wait with docker exec, then establish a single client connection.
  for (let i = 0; i < 60; i++) {
    try { execFileSync('docker', ['exec', name, 'pg_isready', '-U', 'wc_migrator_dev'], { stdio: 'ignore' }); ready = true; break; } catch { await setTimeout(250); }
  }
  assert.ok(ready); await client.connect();
  for (const file of ['000_roles.sql', '001_schema.sql', '002_constraints.sql', '003_rls.sql', '004_auth_context.sql', '005_password_recovery.sql', '006_companies.sql', '008_recovery_steps.sql']) {
    step = file; await client.query(readFileSync(new URL(`../prisma/sql/${file}`, import.meta.url), 'utf8'));
  }
  await client.query('CREATE SCHEMA wc_ops AUTHORIZATION wc_migrator_dev; REVOKE ALL ON SCHEMA wc_ops FROM PUBLIC');
  const cid = randomUUID();
  await client.query(`INSERT INTO app_private.company(id,trade_name,legal_name,ruc,tax_address,contact_email,contact_phone)
    VALUES($1,'Synthetic','Synthetic','1234567890123','Synthetic','synthetic@example.test','+593999999999')`, [cid]);
  const before = (await client.query('SELECT row_to_json(c)::text AS value FROM app_private.company c WHERE id=$1', [cid])).rows[0].value;
  step = 'forced_rollback';
  let reached = false;
  await assert.rejects(applyCatalogTransaction(client, () => { reached = true; throw new Error('SYNTHETIC_PRECOMMIT_FAILURE'); }), (error: unknown) => {
    if (!reached && error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && /^[A-Z0-9]{5}$/.test(error.code)) console.error(`ISOLATED_SQL_CODE=${error.code}`);
    return true;
  }); count++;
  check(reached, 'forced_failure_reaches_before_commit');
  check(classifyCatalog(await catalogInventory(client)) === 'ABSENT', 'rollback_removes_tables_functions_and_receipt');
  check((await client.query('SELECT row_to_json(c)::text AS value FROM app_private.company c WHERE id=$1', [cid])).rows[0].value === before, 'rollback_preserves_data');
  step = 'apply'; await applyCatalogTransaction(client); count++;
  await verifyCatalogReceipt(client); count++;
  check((await client.query('SELECT row_to_json(c)::text AS value FROM app_private.company c WHERE id=$1', [cid])).rows[0].value === before, 'apply_preserves_prior_company');
  const applied = (await client.query('SELECT applied_at::text FROM wc_ops.catalog_receipt')).rows[0].applied_at;
  await assert.rejects(applyCatalogTransaction(client)); count++;
  check((await client.query('SELECT applied_at::text FROM wc_ops.catalog_receipt')).rows[0].applied_at === applied, 'repeat_does_not_reapply_or_change_receipt');
  await client.query("UPDATE wc_ops.catalog_receipt SET schema_checksum='tampered'");
  await assert.rejects(verifyCatalogReceipt(client)); count++;
  console.log(`CATALOG_APPLY_TEST_OK ${count} checks; actual transaction rollback/receipt/reapply/tamper, synthetic isolated PG17 only.`);
} catch {
  console.error(`CATALOG_APPLY_TEST_FAILED step=${step} phase=${catalogApplyPhase}; sanitized.`); process.exitCode = 1;
} finally {
  await client?.end().catch(() => undefined);
  if (started) execFileSync('docker', ['stop', name], { stdio: 'ignore', timeout: 30000 });
}
