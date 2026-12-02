/** Explicit one-shot cleanup of proven auth-real fixtures ONLY, with encrypted restored backup. */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from 'pg';
import { gate, loadProfiles } from './auth-local-core.js';
import { backupAndRestore } from './companies-local.js';
import { profileFiles } from './recovery-dev-preflight.js';
import { verifyCatalogDev } from './catalog-dev.js';
import { auditTestCompanies } from './test-company-audit.js';

export interface TablePlan { schema: string; table: string }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const run = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
export function cleanupSql(ids: string[], membershipCount: number, tables: TablePlan[]): string {
  gate(ids.length > 0 && ids.every(id => uuid.test(id)) && new Set(ids).size === ids.length && Number.isSafeInteger(membershipCount) && membershipCount >= 0);
  gate(tables.length > 0 && tables.every(t => ['app_private', 'wc_ops'].includes(t.schema) && /^[a-z_]+$/.test(t.table)));
  const target = `ARRAY[${ids.map(id => `'${id}'::uuid`).join(',')}]`;
  const references = ['membership', 'branch', 'invitation', 'invitation_emission', 'category', 'product'];
  const digests = tables.map(t => {
    const filter = t.schema === 'app_private' && t.table === 'company' ? `WHERE id<>ALL(${target})` :
      t.schema === 'app_private' && t.table === 'membership' ? `WHERE company_id<>ALL(${target})` : '';
    return `(SELECT count(*)::text||':'||encode(sha256(convert_to(coalesce(string_agg(row_to_json(t)::text,E'\\n' ORDER BY row_to_json(t)::text COLLATE "C"),''),'UTF8')),'hex') FROM (SELECT * FROM "${t.schema}"."${t.table}" ${filter}) t)`;
  });
  const roles = "(SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(r) ORDER BY rolname)::text,''),'UTF8')),'hex') FROM pg_authid r WHERE left(rolname,3)='wc_')";
  return `BEGIN;
SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s';
${tables.map(t => `LOCK TABLE "${t.schema}"."${t.table}" IN SHARE ROW EXCLUSIVE MODE;`).join('\n')}
DO $cleanup$
DECLARE previous text[]; after_data text[]; roles_before text; removed integer;
BEGIN
  -- Any newly introduced relationship requires an explicit reviewed cleanup plan.
  IF EXISTS(SELECT 1 FROM pg_constraint f JOIN pg_class t ON t.oid=f.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE f.contype='f' AND f.confrelid='app_private.company'::regclass
    AND (n.nspname<>'app_private' OR t.relname NOT IN (${references.map(t => `'${t}'`).join(',')}))) THEN RAISE EXCEPTION 'unreviewed relationship'; END IF;
  IF (SELECT count(*) FROM app_private.company WHERE id=ANY(${target})
    AND ((trade_name~'^SYNTHETIC auth-real ${run}$' AND legal_name='SYNTHETIC fixture test/auth-real.ts')
      OR (trade_name~'^SYNTHETIC page ${run} ([0-9]|1[0-9]|20)$' AND legal_name='SYNTHETIC pagination'))
    AND tax_address='SYNTHETIC TEST ONLY' AND contact_email~'^auth-check-${run}@example[.]test$'
    AND contact_phone='+593999999999')<>${ids.length} THEN RAISE EXCEPTION 'fixture identity changed'; END IF;
  IF (SELECT count(*) FROM app_private.membership WHERE company_id=ANY(${target}))<>${membershipCount}
    OR EXISTS(SELECT 1 FROM app_private.membership m JOIN app_private.app_user u ON u.id=m.user_id
      WHERE m.company_id=ANY(${target}) AND u.email_normalized!~'^auth-check-${run}@example[.]test$') THEN RAISE EXCEPTION 'membership changed'; END IF;
  ${references.filter(t => t !== 'membership').map(t => `IF EXISTS(SELECT 1 FROM app_private.${t} WHERE company_id=ANY(${target})) THEN RAISE EXCEPTION 'dependent records preserved'; END IF;`).join('\n')}
  previous:=ARRAY[${digests.join(',')}]; roles_before:=${roles};
  DELETE FROM app_private.membership WHERE company_id=ANY(${target});
  GET DIAGNOSTICS removed=ROW_COUNT; IF removed<>${membershipCount} THEN RAISE EXCEPTION 'membership count changed'; END IF;
  DELETE FROM app_private.company WHERE id=ANY(${target});
  GET DIAGNOSTICS removed=ROW_COUNT; IF removed<>${ids.length} THEN RAISE EXCEPTION 'company count changed'; END IF;
  after_data:=ARRAY[${digests.join(',')}];
  IF previous IS DISTINCT FROM after_data OR roles_before IS DISTINCT FROM ${roles} THEN RAISE EXCEPTION 'preserved data changed'; END IF;
END $cleanup$;
COMMIT;`;
}
export async function cleanTestCompanies(source: string): Promise<void> {
  await verifyCatalogDev(source);
  const profiles = loadProfiles(source); const client = new Client({ connectionString: profiles.admin.AUTH_DEV_ADMIN_URL, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
    gate((await client.query('SELECT pg_try_advisory_lock(174013,1) AS safe')).rows[0].safe);
    const audit = await auditTestCompanies(client);
    gate(audit.candidateCount > 0 && audit.nonSyntheticMemberships === 0 && Object.entries(audit.dependencies).every(([t, n]) => t === 'membership' || n === 0));
    const tables = (await client.query<TablePlan>(`SELECT n.nspname schema,c.relname "table" FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname IN ('app_private','wc_ops') AND c.relkind='r' ORDER BY n.nspname,c.relname`)).rows;
    const sql = cleanupSql(audit.candidateIds, audit.dependencies.membership!, tables);
    const checksum = createHash('sha256').update(sql).digest('hex');
    let rehearsed = false;
    const backup = await backupAndRestore(client, { profileRoot: source, profileFiles,
      afterRestore: psql => { psql(sql); rehearsed = true; } });
    gate(rehearsed);
    const current = await auditTestCompanies(client);
    gate(JSON.stringify(current) === JSON.stringify(audit));
    try { await client.query(sql); } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
    const after = await auditTestCompanies(client);
    gate(after.candidateCount === 0 && JSON.stringify(after.keep) === JSON.stringify(audit.keep));
    writeFileSync(resolve(backup.folder, 'test-company-cleanup.json'), JSON.stringify({ version: 1, at: new Date().toISOString(), checksum,
      removedCompanyIds: audit.candidateIds, removedMemberships: audit.dependencies.membership,
      companiesKept: audit.keep.map(row => row.id), userAccountsPreserved: true, passwordsSessionsPreserved: true,
      otherTablesPreserved: true, restoreRehearsed: true }), { flag: 'wx', mode: 0o600 });
    console.log(`TEST_COMPANY_CLEANUP_OK removedCompanies=${audit.candidateCount} removedSyntheticMemberships=${audit.dependencies.membership} keptCompanies=${after.keep.length} usersPreserved=true encryptedBackup=${backup.folder}`);
  } finally { await client.end().catch(() => undefined); }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [flag, source, ...extra] = process.argv.slice(2);
  if (flag !== '--apply-approved-fixtures' || !source || extra.length) { console.error('Uso: test-company-cleanup.ts --apply-approved-fixtures <fuente>. Requiere aprobación previa.'); process.exitCode = 1; }
  else await cleanTestCompanies(resolve(source)).catch(() => { console.error('TEST_COMPANY_CLEANUP_BLOCKED: no borrar dependencias ni adoptar cambios; revisar respaldo antes de reintentar.'); process.exitCode = 1; });
}
