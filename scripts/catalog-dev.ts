/** Authorized known-local DEV only. SQL009+010 and receipt atomic; never bootstrap users or alter credentials. */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from 'pg';
import { adminUser, gate, loadProfiles, unwrapSql } from './auth-local-core.js';
import { catalogBundle, catalogSecurityStructure, catalogStructure } from './catalog-rehearsal.js';
import { catalogInventory, catalogPreflight, classifyCatalog } from './catalog-preflight.js';
import { preflight, profileFiles, validateSource } from './recovery-dev-preflight.js';
import { projectionSql } from './recovery-steps-local.js';
import { checkCatalogSchema } from './render-catalog-sql.js';

const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
export let catalogApplyPhase = 'start';
interface Table { schema: string; table: string; columns: string[] }
export function checkBackupEvidence(folder: string, checksums: Record<string, string>): void {
  gate(process.env.LOCALAPPDATA);
  const base = resolve(process.env.LOCALAPPDATA, 'WhatsCommerceEC/backups');
  gate(dirname(resolve(folder)) === base && !lstatSync(folder).isSymbolicLink());
  for (const file of ['catalog-rehearsal.json', 'verified.json', 'key.dpapi', 'backup.aes-gcm.json']) {
    const stat = lstatSync(resolve(folder, file)); gate(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0);
  }
  const rehearsal = JSON.parse(readFileSync(resolve(folder, 'catalog-rehearsal.json'), 'utf8')) as Record<string, unknown>;
  const restored = JSON.parse(readFileSync(resolve(folder, 'verified.json'), 'utf8')) as Record<string, unknown>;
  gate(rehearsal.version === 1 && rehearsal.restoreVerified === true && rehearsal.cloneNetwork === 'none'
    && rehearsal.previousDataUnchangedInClone === true && rehearsal.rolesCredentialsUnchangedInClone === true
    && rehearsal.sourceProfilesUnchanged === true && rehearsal.devSqlApplied === false
    && rehearsal.devCatalogStillAbsent === true && restored.restoreChecked === true
    && rehearsal.priorTables === restored.tablesVerified);
  const received = rehearsal.checksums as Record<string, unknown> | undefined;
  gate(received && Object.keys(received).length === 2 && Object.entries(checksums).every(([file, hash]) => received[file] === hash));
  const age = Date.now() - Date.parse(String(rehearsal.at));
  gate(Number.isFinite(age) && age >= 0 && age < 24 * 60 * 60 * 1000);
}
export async function verifyCatalogReceipt(client: Client): Promise<void> {
  const expected = catalogBundle().checksums;
  const result = await client.query(`SELECT r.schema_checksum,r.access_checksum,pg_get_userbyid(c.relowner) AS owner,
    NOT EXISTS(SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee=0) AS private
    FROM wc_ops.catalog_receipt r JOIN pg_class c ON c.oid='wc_ops.catalog_receipt'::regclass`);
  gate(result.rowCount === 1 && result.rows[0].owner === adminUser && result.rows[0].private
    && result.rows[0].schema_checksum === expected['009_catalog_schema.sql'] && result.rows[0].access_checksum === expected['010_catalog_access.sql']);
  gate((await client.query(catalogSecurityStructure)).rows[0].safe === true);
}
export async function verifyCatalogDev(source: string): Promise<void> {
  checkCatalogSchema(); validateSource(source);
  const profiles = loadProfiles(source);
  const client = new Client({ connectionString: profiles.admin.AUTH_DEV_ADMIN_URL, connectionTimeoutMillis: 5000 });
  try {
    await client.connect(); await client.query('SET default_transaction_read_only=on'); await preflight(client);
    const receipt008 = await client.query('SELECT checksum FROM wc_ops.recovery_steps_receipt');
    gate(receipt008.rowCount === 1 && receipt008.rows[0].checksum === sha(readFileSync(new URL('../prisma/sql/008_recovery_steps.sql', import.meta.url))));
    await verifyCatalogReceipt(client);
    console.log('CATALOG_DEV_VERIFY_OK receipt009010=true FORCE_RLS=true minimalPrivileges=true SQL007absent=true readOnly=true');
  } finally { await client.end().catch(() => undefined); }
}
export async function applyCatalogTransaction(client: Client, beforeCommit: () => void = () => {}): Promise<void> {
    const bundle = catalogBundle();
    catalogApplyPhase = 'maintenance_lock';
    gate((await client.query('SELECT pg_try_advisory_lock(174013,1) AS safe')).rows[0].safe);
    await client.query('BEGIN');
    try {
      await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s'");
      catalogApplyPhase = 'absence';
      gate(classifyCatalog(await catalogInventory(client)) === 'ABSENT');
      const tables = await client.query<Table>(`SELECT n.nspname schema,c.relname "table",array_agg(a.attname::text ORDER BY a.attnum) columns
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
        WHERE n.nspname IN ('app_private','wc_ops') AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped
        GROUP BY n.nspname,c.relname ORDER BY n.nspname,c.relname`);
      gate(tables.rows.length > 0);
      catalogApplyPhase = 'table_locks';
      for (const table of tables.rows) { projectionSql(table); await client.query(`LOCK TABLE "${table.schema}"."${table.table}" IN SHARE ROW EXCLUSIVE MODE`); }
      const snapshot = async () => {
        const hashes: string[] = []; for (const table of tables.rows) hashes.push((await client.query(projectionSql(table))).rows[0].digest); return hashes;
      };
      const rolesSql = "SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(r) ORDER BY rolname)::text,''),'UTF8')),'hex') AS digest FROM pg_authid r WHERE left(rolname,3)='wc_'";
      catalogApplyPhase = 'snapshot';
      const before = await snapshot(); const rolesBefore = (await client.query(rolesSql)).rows[0].digest;
      catalogApplyPhase = 'sql009010';
      await client.query(unwrapSql(bundle.sql)); await client.query('RESET ROLE');
      catalogApplyPhase = 'compare';
      gate(JSON.stringify(before) === JSON.stringify(await snapshot()) && rolesBefore === (await client.query(rolesSql)).rows[0].digest);
      gate((await client.query(catalogStructure)).rows[0].safe === true);
      catalogApplyPhase = 'receipt';
      await client.query(`CREATE TABLE wc_ops.catalog_receipt(schema_checksum text NOT NULL,access_checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT clock_timestamp()); REVOKE ALL ON wc_ops.catalog_receipt FROM PUBLIC`);
      await client.query('INSERT INTO wc_ops.catalog_receipt(schema_checksum,access_checksum) VALUES($1,$2)',
        [bundle.checksums['009_catalog_schema.sql'], bundle.checksums['010_catalog_access.sql']]);
      await verifyCatalogReceipt(client);
      catalogApplyPhase = 'before_commit';
      beforeCommit();
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
}
export async function applyCatalogDev(source: string, folder: string): Promise<void> {
  await catalogPreflight(source); const bundle = catalogBundle(); checkBackupEvidence(folder, bundle.checksums);
  const fingerprints = () => Object.fromEntries(profileFiles.filter(file => existsSync(resolve(source, file))).map(file => [file, sha(readFileSync(resolve(source, file)))]));
  const profileBefore = fingerprints(); const profiles = loadProfiles(source);
  const client = new Client({ connectionString: profiles.admin.AUTH_DEV_ADMIN_URL, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
    await applyCatalogTransaction(client, () => gate(JSON.stringify(profileBefore) === JSON.stringify(fingerprints())));
    // Evidence outside Git; if this write fails, receipt remains authoritative. Never reapply blindly.
    writeFileSync(resolve(folder, 'catalog-dev-applied.json'), JSON.stringify({ version: 1, at: new Date().toISOString(), checksums: bundle.checksums,
      dataUnchanged: true, rolesCredentialsUnchanged: true, sourceProfilesUnchanged: true, receiptAtomic: true }), { flag: 'wx', mode: 0o600 });
    console.log('CATALOG_DEV_APPLY_OK onlySQL009010=true dataUnchanged=true rolesCredentialsUnchanged=true receiptAtomic=true');
  } finally { await client.end().catch(() => undefined); }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [flag, source, folder, ...extra] = process.argv.slice(2);
  const valid = !!source && !extra.length && ((flag === '--verify' && !folder) || (flag === '--apply-approved-dev' && !!folder));
  if (!valid) { console.error('Uso: catalog-dev.ts --verify <fuente> | --apply-approved-dev <fuente> <backup-verificado>. Requiere autorización explícita.'); process.exitCode = 1; }
  else await (flag === '--verify' ? verifyCatalogDev(resolve(source)) : applyCatalogDev(resolve(source), resolve(folder!))).catch(() => {
    console.error('CATALOG_DEV_BLOCKED: revisar recibo/backup/precondiciones antes de reintentar; no restaura ni reaplica automáticamente.'); process.exitCode = 1;
  });
}
