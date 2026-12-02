/** Authorized local DEV only: restored encrypted backup, clone rehearsal, atomic SQL011–013 + receipt. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from 'pg';
import { gate, loadProfiles, unwrapSql } from './auth-local-core.js';
import { verifyCatalogDev } from './catalog-dev.js';
import { backupAndRestore } from './companies-local.js';
import { profileFiles } from './recovery-dev-preflight.js';
import { projectionSql } from './recovery-steps-local.js';

const files = ['011_initial_access.sql','012_initial_access_functions.sql','013_initial_access_delivery.sql'];
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
export function initialBundle() {
  const texts = files.map(file => readFileSync(new URL(`../prisma/sql/${file}`,import.meta.url),'utf8'));
  return { checksums:Object.fromEntries(files.map((file,i) => [file,sha(texts[i]!)])),
    sql:texts.map(text => `${unwrapSql(text)}\nRESET ROLE;`).join('\n') };
}
export const initialSecurity = `SELECT
 (SELECT count(*)=2 AND bool_and(relrowsecurity AND relforcerowsecurity AND pg_get_userbyid(relowner)='wc_data_owner')
   FROM pg_class WHERE oid IN ('app_private.initial_access_subject'::regclass,'app_private.initial_access_emission'::regclass))
 AND (SELECT count(*)=9 AND bool_and(prosecdef AND pg_get_userbyid(proowner)='wc_initial_access_owner' AND proconfig @> ARRAY['search_path=pg_catalog, pg_temp'])
   FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='app_api' AND (p.proname LIKE 'initial\\_%' ESCAPE '\\' OR p.proname='_initial_email_guard'))
 AND (SELECT NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls AND NOT rolinherit AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication
   FROM pg_roles WHERE rolname='wc_initial_access_owner')
 AND NOT EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid OR r.oid=m.member WHERE r.rolname='wc_initial_access_owner')
 AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   WHERE n.nspname='app_api' AND (p.proname LIKE 'initial\\_%' ESCAPE '\\' OR p.proname='_initial_email_guard') AND a.grantee=0)
 AND NOT EXISTS(SELECT 1 FROM pg_class c CROSS JOIN pg_roles r CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) permission
   WHERE c.oid IN ('app_private.initial_access_subject'::regclass,'app_private.initial_access_emission'::regclass)
   AND r.rolname IN ('wc_platform','wc_identity','wc_delivery','wc_tenant') AND has_table_privilege(r.rolname,c.oid,permission))
 AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace CROSS JOIN pg_roles r
   WHERE n.nspname='app_api' AND (p.proname LIKE 'initial\\_%' ESCAPE '\\' OR p.proname='_initial_email_guard')
   AND r.rolname IN ('wc_platform','wc_identity','wc_delivery','wc_tenant')
   AND has_function_privilege(r.rolname,p.oid,'EXECUTE') IS DISTINCT FROM
    ((r.rolname='wc_platform' AND p.proname IN ('initial_prepare','initial_recipient'))
      OR (r.rolname='wc_identity' AND p.proname IN ('initial_credential','initial_consume','initial_complete'))
      OR (r.rolname='wc_delivery' AND p.proname IN ('initial_pending','initial_claim','initial_finish'))))
 AND EXISTS(SELECT 1 FROM pg_index WHERE indexrelid='app_private.membership_single_company_key'::regclass AND indisunique AND indisvalid)
 AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='app_private.app_user'::regclass AND tgname='initial_email_guard' AND tgenabled='O')
 AS safe`;
const absence = `SELECT to_regclass('app_private.initial_access_subject') IS NULL AND to_regclass('app_private.initial_access_emission') IS NULL
 AND to_regclass('wc_ops.initial_access_receipt') IS NULL AND to_regclass('app_private.membership_single_company_key') IS NULL
 AND NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='wc_initial_access_owner')
 AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='app_api' AND (p.proname LIKE 'initial\\_%' ESCAPE '\\' OR p.proname='_initial_email_guard'))
 AND NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='app_private.app_user'::regclass AND tgname='initial_email_guard')
 AND NOT EXISTS(SELECT user_id FROM app_private.membership GROUP BY user_id HAVING count(*)>1) AS safe`;
const inventory = `SELECT n.nspname schema,c.relname "table",array_agg(a.attname::text ORDER BY a.attnum) columns FROM pg_class c
 JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid WHERE n.nspname IN ('app_private','wc_ops') AND c.relkind='r'
 AND a.attnum>0 AND NOT a.attisdropped GROUP BY n.nspname,c.relname ORDER BY n.nspname,c.relname`;
const roles = `SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(r) ORDER BY rolname)::text,''),'UTF8')),'hex') digest
 FROM pg_authid r WHERE left(rolname,3)='wc_' AND rolname<>'wc_initial_access_owner'`;
interface Table { schema:string; table:string; columns:string[] }
export async function verifyInitialReceipt(client: Pick<Client,'query'>) {
  const rows = await client.query(`SELECT checksums,pg_get_userbyid(c.relowner)=session_user AS owned,
    NOT EXISTS(SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee=0) AS private
    FROM wc_ops.initial_access_receipt r CROSS JOIN pg_class c WHERE c.oid='wc_ops.initial_access_receipt'::regclass`);
  const expected=initialBundle().checksums; const received=rows.rows[0]?.checksums as Record<string,unknown> | undefined;
  gate(rows.rowCount === 1 && rows.rows[0].owned && rows.rows[0].private && received
    && Object.keys(received).length === files.length && Object.entries(expected).every(([file,checksum]) => received[file]===checksum));
  gate((await client.query(initialSecurity)).rows[0].safe === true);
}
export async function applyInitialTransaction(client: Pick<Client,'query'>, beforeCommit: () => void = () => {}) {
  gate((await client.query('SELECT pg_try_advisory_lock(174013,1) safe')).rows[0].safe);
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s'");
    gate((await client.query(absence)).rows[0].safe === true);
    const tables = (await client.query<Table>(inventory)).rows; gate(tables.length>0);
    for (const t of tables) { projectionSql(t); await client.query(`LOCK TABLE "${t.schema}"."${t.table}" IN SHARE ROW EXCLUSIVE MODE`); }
    const snapshot = async () => { const values:string[]=[]; for (const t of tables) values.push((await client.query(projectionSql(t))).rows[0].digest); return values; };
    const before = await snapshot(); const beforeRoles = (await client.query(roles)).rows[0].digest;
    const bundle = initialBundle(); await client.query(bundle.sql); await client.query('RESET ROLE');
    gate(JSON.stringify(before) === JSON.stringify(await snapshot()) && beforeRoles === (await client.query(roles)).rows[0].digest);
    await client.query(`CREATE TABLE wc_ops.initial_access_receipt(checksums jsonb NOT NULL,applied_at timestamptz NOT NULL DEFAULT clock_timestamp());
      REVOKE ALL ON wc_ops.initial_access_receipt FROM PUBLIC`);
    await client.query('INSERT INTO wc_ops.initial_access_receipt(checksums) VALUES($1::jsonb)',[JSON.stringify(bundle.checksums)]);
    await verifyInitialReceipt(client); beforeCommit(); await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
}
export async function applyInitialDev(source:string) {
  await verifyCatalogDev(source);
  const profiles = loadProfiles(source); const client = new Client({ connectionString:profiles.admin.AUTH_DEV_ADMIN_URL,connectionTimeoutMillis:5000 });
  const fingerprint = () => JSON.stringify(Object.fromEntries(profileFiles.filter(file => existsSync(resolve(source,file))).map(file => [file,sha(readFileSync(resolve(source,file)))])));
  const beforeProfiles = fingerprint(); const bundle = initialBundle();
  try {
    await client.connect(); gate((await client.query(absence)).rows[0].safe === true);
    gate((await client.query('SELECT pg_try_advisory_lock(174013,1) safe')).rows[0].safe);
    let rehearsed=false;
    const backup = await backupAndRestore(client,{ profileRoot:source,profileFiles,afterRestore: psql => {
      gate(psql(absence).trim() === 't');
      const tables = JSON.parse(psql(`SELECT json_agg(t)::text FROM (${inventory}) t`)) as Table[];
      const snapshot = () => tables.map(t => psql(projectionSql(t)));
      const before = snapshot(); const beforeRoles = psql(roles);
      psql(`BEGIN; ${bundle.sql} COMMIT;`);
      gate(JSON.stringify(before) === JSON.stringify(snapshot()) && beforeRoles === psql(roles) && psql(initialSecurity).trim() === 't'); rehearsed=true;
    } });
    gate(rehearsed && beforeProfiles === fingerprint() && JSON.stringify(bundle.checksums) === JSON.stringify(initialBundle().checksums));
    await applyInitialTransaction(client,() => gate(beforeProfiles === fingerprint()));
    writeFileSync(resolve(backup.folder,'initial-access-dev-applied.json'),JSON.stringify({ version:1,at:new Date().toISOString(),checksums:bundle.checksums,
      restoredBackup:true,isolatedRehearsal:true,dataAndExistingRolesPreserved:true,profilesPreserved:true,receiptAtomic:true }),{ flag:'wx',mode:0o600 });
    console.log(`INITIAL_ACCESS_DEV_APPLIED; backup=${backup.folder}; dataPreserved=true; API/worker require explicit configuration.`);
  } finally { await client.end().catch(() => undefined); }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [flag,source,...extra]=process.argv.slice(2);
  if (flag!=='--apply-approved-dev' || !source || extra.length) { console.error('Uso: initial-access-dev.ts --apply-approved-dev <fuente>. Requiere respaldo/ensayo y aprobación.'); process.exitCode=1; }
  else await applyInitialDev(resolve(source)).catch(() => { console.error('INITIAL_ACCESS_DEV_BLOCKED; revisar recibo/backup, no reaplicar automáticamente.'); process.exitCode=1; });
}
