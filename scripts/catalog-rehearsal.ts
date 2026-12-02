/** Authorized backup + isolated restore/rehearsal ONLY. There is no DEV apply mode. */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from 'pg';
import { gate, loadProfiles, unwrapSql } from './auth-local-core.js';
import { backupAndRestore } from './companies-local.js';
import { profileFiles } from './recovery-dev-preflight.js';
import { catalogFiles, catalogPreflight } from './catalog-preflight.js';
import { projectionSql } from './recovery-steps-local.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
interface Table { schema: string; table: string; columns: string[] }
export function catalogBundle(): { sql: string; checksums: Record<string, string> } {
  const texts = catalogFiles.map(file => readFileSync(resolve(root, 'prisma/sql', file)));
  // Both new files, one transaction. RESET ROLE between sections is essential.
  return { sql: `BEGIN;\nSET LOCAL lock_timeout='5s';\nSET LOCAL statement_timeout='30s';\n${texts.map(text => `${unwrapSql(text.toString('utf8'))}\nRESET ROLE;`).join('\n')}\nCOMMIT;`,
    checksums: Object.fromEntries(catalogFiles.map((file, i) => [file, sha(texts[i]!)])) };
}
export const catalogSecurityStructure = `SELECT
  (SELECT count(*)=2 AND bool_and(c.relrowsecurity AND c.relforcerowsecurity AND pg_get_userbyid(c.relowner)='wc_data_owner')
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='app_private' AND c.relname IN ('product','category'))
  AND (SELECT count(*)=5 AND bool_and(p.prosecdef AND pg_get_userbyid(p.proowner)='wc_tenant_owner'
    AND p.proconfig @> ARRAY['search_path=pg_catalog, pg_temp']) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='app_api' AND p.proname IN ('catalog_authorize','catalog_products','catalog_categories','catalog_category','catalog_product'))
  AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    WHERE n.nspname='app_api' AND (left(p.proname,8)='catalog_' OR left(p.proname,9)='_catalog_' OR p.proname IN ('_category_full','_product_full'))
    AND a.grantee=0 AND a.privilege_type='EXECUTE')
  AND (SELECT count(*)=5 AND bool_and(has_function_privilege('wc_tenant',p.oid,'EXECUTE')
    AND NOT has_function_privilege('wc_platform',p.oid,'EXECUTE') AND NOT has_function_privilege('wc_identity',p.oid,'EXECUTE')
    AND NOT has_function_privilege('wc_delivery',p.oid,'EXECUTE')) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='app_api' AND left(p.proname,8)='catalog_')
  AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace CROSS JOIN pg_roles r
    WHERE n.nspname='app_api' AND (left(p.proname,9)='_catalog_' OR p.proname IN ('_category_full','_product_full'))
    AND r.rolname IN ('wc_identity','wc_tenant','wc_platform','wc_delivery') AND has_function_privilege(r.rolname,p.oid,'EXECUTE'))
  AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN pg_roles r
    CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) permission
    WHERE n.nspname='app_private' AND c.relname IN ('product','category') AND r.rolname IN ('wc_identity','wc_tenant','wc_platform','wc_delivery')
    AND has_table_privilege(r.rolname,c.oid,permission))
  AND (SELECT count(*)=2 FROM pg_policy p WHERE p.polrelid IN ('app_private.product'::regclass,'app_private.category'::regclass)
    AND p.polname='deny_runtime_all' AND NOT p.polpermissive AND pg_get_expr(p.polqual,p.polrelid)='false'
    AND pg_get_expr(p.polwithcheck,p.polrelid)='false')
  AND (SELECT count(*)=2 FROM pg_constraint WHERE conrelid='app_private.product'::regclass
    AND conname IN ('product_company_id_category_id_fkey','product_price_check'))
  AND (SELECT count(*)=1 FROM pg_indexes WHERE schemaname='app_private' AND indexname='product_company_id_code_key') AS safe`;
export const catalogStructure = catalogSecurityStructure.replace(' AS safe',
  ' AND (SELECT count(*)=0 FROM app_private.product) AND (SELECT count(*)=0 FROM app_private.category) AS safe');

/** Callback receives ONLY docker-exec psql for the newly restored network-none clone. */
export function rehearseCatalog(psql: (sql: string) => string): { priorTables: number; checksums: Record<string, string> } {
  const inventory = JSON.parse(psql(`SELECT json_build_object('tables',(SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='app_private' AND c.relname IN ('category','product')),
    'functions',(SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='app_api' AND (left(p.proname,8)='catalog_' OR left(p.proname,9)='_catalog_' OR p.proname IN ('_category_full','_product_full'))))`)) as { tables: number; functions: number };
  gate(inventory.tables === 0 && inventory.functions === 0);
  const plan = JSON.parse(psql(`SELECT coalesce(json_agg(t ORDER BY t.schema,t.table),'[]')::text FROM (
    SELECT n.nspname schema,c.relname "table",array_agg(a.attname ORDER BY a.attnum) columns FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
    WHERE n.nspname IN ('app_private','wc_ops') AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped GROUP BY n.nspname,c.relname) t`)) as Table[];
  gate(plan.length > 0);
  const fingerprint = () => plan.map(table => psql(projectionSql(table)));
  const rolesSql = "SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(r) ORDER BY rolname)::text,''),'UTF8')),'hex') FROM pg_authid r WHERE left(rolname,3)='wc_'";
  const before = fingerprint(); const rolesBefore = psql(rolesSql); const bundle = catalogBundle();
  psql(bundle.sql);
  gate(JSON.stringify(before) === JSON.stringify(fingerprint()) && rolesBefore === psql(rolesSql));
  gate(psql(catalogStructure) === 't');
  gate(psql(`BEGIN; SET LOCAL ROLE wc_tenant; SELECT app_api.catalog_authorize('11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333')->>'code'; ROLLBACK;`) === 'UNAUTHENTICATED');
  return { priorTables: plan.length, checksums: bundle.checksums };
}
function profileHashes(source: string): Record<string, string> {
  return Object.fromEntries(profileFiles.filter(file => existsSync(resolve(source, file))).map(file => {
    const path = resolve(source, file); gate(lstatSync(path).isFile() && !lstatSync(path).isSymbolicLink());
    return [file, sha(readFileSync(path))];
  }));
}
export async function prepareCatalogBackup(source: string): Promise<void> {
  await catalogPreflight(source);
  const profilesBefore = profileHashes(source); const profiles = loadProfiles(source);
  const client = new Client({ connectionString: profiles.admin.AUTH_DEV_ADMIN_URL, connectionTimeoutMillis: 5000 });
  try {
    await client.connect(); await client.query('SET default_transaction_read_only=on');
    let rehearsal: ReturnType<typeof rehearseCatalog> | undefined;
    const backup = await backupAndRestore(client, { profileRoot: source, profileFiles,
      afterRestore: psql => { rehearsal = rehearseCatalog(psql); } });
    gate(rehearsal && JSON.stringify(profilesBefore) === JSON.stringify(profileHashes(source)));
    await catalogPreflight(source); // DEV still has no catalogue; no writes to the source DB.
    writeFileSync(resolve(backup.folder, 'catalog-rehearsal.json'), JSON.stringify({ version: 1, at: new Date().toISOString(),
      ...rehearsal, restoreVerified: true, cloneNetwork: 'none', previousDataUnchangedInClone: true,
      rolesCredentialsUnchangedInClone: true, sourceProfilesUnchanged: true, devCatalogStillAbsent: true,
      devSqlApplied: false }), { flag: 'wx', mode: 0o600 });
    console.log(`CATALOG_BACKUP_REHEARSAL_OK priorTables=${rehearsal.priorTables} devSqlApplied=false encryptedFolder=${backup.folder}`);
  } finally { await client.end().catch(() => undefined); }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [flag, source, ...extra] = process.argv.slice(2);
  if (flag !== '--backup-rehearse-only' || !source || extra.length) {
    console.error('Uso: catalog-rehearsal.ts --backup-rehearse-only <checkout-principal>. Requiere aprobación previa; no aplica DEV.'); process.exitCode = 1;
  } else await prepareCatalogBackup(resolve(source)).catch(() => {
    console.error('CATALOG_BACKUP_REHEARSAL_FAILED: revisar evidencia privada; no se aplica ni restaura DEV automáticamente.'); process.exitCode = 1;
  });
}
