/** Cleanup SQL exercised only in a new network-none PG17 container. No DEV profiles. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { cleanupSql } from '../scripts/test-company-cleanup.js';

const name = `wc-fixture-clean-${randomUUID().slice(0, 8)}`;
let started = false; let step = 'start'; let checks = 0;
const run = (sql: string) => execFileSync('docker', ['exec', '-i', name, 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'],
  { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 60000 }).trim();
const check = (ok: unknown, label: string) => { step = label; assert.ok(ok); checks++; };
try {
  execFileSync('docker', ['run', '--rm', '-d', '--network', 'none', '--name', name, '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:17-alpine'],
    { stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 }); started = true;
  let ready = false; for (let i = 0; i < 60; i++) { try { run('SELECT 1'); ready = true; break; } catch { await setTimeout(250); } } assert.ok(ready);
  for (const file of ['000_roles.sql', '001_schema.sql', '002_constraints.sql', '003_rls.sql', '004_auth_context.sql', '005_password_recovery.sql',
    '006_companies.sql', '008_recovery_steps.sql', '009_catalog_schema.sql', '010_catalog_access.sql']) {
    step = file; run(readFileSync(new URL(`../prisma/sql/${file}`, import.meta.url), 'utf8'));
  }
  const fixture = randomUUID(); const real = randomUUID(); const user = randomUUID(); const rid = randomUUID();
  run(`INSERT INTO app_private.company(id,trade_name,legal_name,ruc,tax_address,contact_email,contact_phone) VALUES
    ('${fixture}','SYNTHETIC auth-real ${rid}','SYNTHETIC fixture test/auth-real.ts','9000000000001','SYNTHETIC TEST ONLY','auth-check-${rid}@example.test','+593999999999'),
    ('${real}','Manual synthetic name only','Registered business','9000000000002','Quito','contact@example.test','+593111111111');
    INSERT INTO app_private.app_user(id,email_normalized,password_hash) VALUES('${user}','auth-check-${rid}@example.test','$argon2id$v=19$synthetic-only');
    INSERT INTO app_private.membership(id,user_id,company_id,role) VALUES('${randomUUID()}','${user}','${fixture}','SELLER');`);
  const plan = JSON.parse(run(`SELECT json_agg(json_build_object('schema',n.nspname,'table',c.relname) ORDER BY n.nspname,c.relname) FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('app_private','wc_ops') AND c.relkind='r'`));
  const companyBefore = run(`SELECT row_to_json(c)::text FROM app_private.company c WHERE id='${real}'`);
  const userBefore = run(`SELECT row_to_json(u)::text FROM app_private.app_user u WHERE id='${user}'`);
  step = 'wrong_count_rollback';
  assert.throws(() => run(cleanupSql([fixture], 2, plan))); checks++;
  check(run('SELECT count(*) FROM app_private.company') === '2', 'wrong_count_preserves_companies');
  step = 'attempt_nonfixture'; assert.throws(() => run(cleanupSql([real], 0, plan))); checks++;
  check(run('SELECT count(*) FROM app_private.company') === '2', 'cannot_delete_manual_company');
  step = 'dependent_data'; const category = randomUUID();
  run(`INSERT INTO app_private.category(id,company_id,name) VALUES('${category}','${fixture}','Synthetic dependent category')`);
  assert.throws(() => run(cleanupSql([fixture], 1, plan))); checks++;
  check(run('SELECT count(*) FROM app_private.membership') === '1', 'dependency_blocks_and_preserves_membership');
  // Remove only this newly inserted test category inside the disposable DB to exercise the successful path.
  run(`DELETE FROM app_private.category WHERE id='${category}'`);
  step = 'apply_cleanup'; run(cleanupSql([fixture], 1, plan));
  check(run('SELECT count(*) FROM app_private.company') === '1', 'deletes_only_fixture');
  check(run('SELECT count(*) FROM app_private.membership') === '0', 'removes_only_fixture_membership');
  check(run(`SELECT row_to_json(c)::text FROM app_private.company c WHERE id='${real}'`) === companyBefore, 'manual_company_identical');
  check(run(`SELECT row_to_json(u)::text FROM app_private.app_user u WHERE id='${user}'`) === userBefore, 'user_password_unchanged');
  assert.throws(() => run(cleanupSql([fixture], 1, plan))); checks++;
  console.log(`FIXTURE_CLEANUP_TEST_OK checks=${checks}; isolated PG17, wrong identity/count/dependencies rollback and preservation.`);
} catch { console.error(`FIXTURE_CLEANUP_TEST_FAILED step=${step}; sanitized.`); process.exitCode = 1; }
finally { if (started) execFileSync('docker', ['stop', name], { stdio: 'ignore', timeout: 30000 }); }
