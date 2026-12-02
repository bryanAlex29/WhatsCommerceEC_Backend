/** Read-only DEV assessment. No apply/backup/serve mode, no profile writes or provisioning. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client, type Pool, type PoolClient } from 'pg';
import { adminUser, gate, loadProfiles } from './auth-local-core.js';
import { preflight, validateSource } from './recovery-dev-preflight.js';
import { checkCatalogSchema } from './render-catalog-sql.js';

const root = fileURLToPath(new URL('../', import.meta.url));
let phase: 'artifacts' | 'source' | 'profiles' | 'connect' | 'target' | 'receipt008' | 'inventory' = 'artifacts';
const sha = (value: Buffer) => createHash('sha256').update(value).digest('hex');
export const catalogFiles = ['009_catalog_schema.sql', '010_catalog_access.sql'] as const;
export interface CatalogInventory { tables: number; functions: number; policies: number; receipts: number }
export function classifyCatalog(inventory: CatalogInventory): 'ABSENT' | 'BLOCKED_EXISTING_OBJECTS' {
  gate(Object.keys(inventory).sort().join() === ['tables', 'functions', 'policies', 'receipts'].sort().join());
  gate(Object.values(inventory).every(v => Number.isSafeInteger(v) && v >= 0));
  return Object.values(inventory).every(v => v === 0) ? 'ABSENT' : 'BLOCKED_EXISTING_OBJECTS';
}
/** Metadata only. Does not read rows from commercial/auth tables or call business functions. */
export async function catalogInventory(client: Pick<Client | PoolClient | Pool, 'query'>): Promise<CatalogInventory> {
  const result = await client.query(`SELECT
    (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='app_private' AND c.relname IN ('category','product')) AS tables,
    (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='app_api' AND (left(p.proname,8)='catalog_' OR left(p.proname,9)='_catalog_'
        OR p.proname IN ('_category_full','_product_full'))) AS functions,
    (SELECT count(*)::int FROM pg_policy WHERE left(polname,8)='catalog_') AS policies,
    (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='wc_ops' AND c.relname IN ('catalog_receipt','catalog_schema_receipt','catalog_access_receipt')) AS receipts`);
  gate(result.rows.length === 1);
  const row = result.rows[0] as CatalogInventory;
  classifyCatalog(row); return row;
}
export async function catalogPreflight(source: string): Promise<void> {
  // Reject missing/modified public artifacts before opening any connection.
  phase = 'artifacts'; checkCatalogSchema(); phase = 'source'; validateSource(source);
  // The profile checkout predates008; its existence there is not evidence of DB state.
  // Validate008 against the authoritative public artifact and its DB receipt below.
  phase = 'profiles'; const profiles = loadProfiles(source); // Existing ignored files only. create=false.
  const client = new Client({ connectionString: profiles.admin.AUTH_DEV_ADMIN_URL, connectionTimeoutMillis: 5000,
    statement_timeout: 5000, query_timeout: 7000 });
  try {
    phase = 'connect'; await client.connect();
    // Enforced server-side for every following transaction, including shared preflight.
    await client.query('SET default_transaction_read_only=on');
    phase = 'target'; await preflight(client); // Local Docker/known DEV target, receipts000–006, roles, no007.
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      phase = 'receipt008'; const receipt = await client.query(`SELECT checksum,pg_get_userbyid(c.relowner) AS owner
        FROM wc_ops.recovery_steps_receipt r JOIN pg_class c ON c.oid='wc_ops.recovery_steps_receipt'::regclass`);
      gate(receipt.rowCount === 1 && receipt.rows[0].owner === adminUser && receipt.rows[0].checksum === sha(readFileSync(resolve(root, 'prisma/sql/008_recovery_steps.sql'))));
      phase = 'inventory'; const inventory = await catalogInventory(client);
      gate(classifyCatalog(inventory) === 'ABSENT');
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
    console.log('CATALOG_PREFLIGHT_OK readOnly=true knownLocalDEV=true receipts000_006_008=true SQL007absent=true catalogObjectsAbsent=true');
    console.log('NOT_ENABLED: este preflight no acredita respaldo/ensayo ni habilitación; aplicaciónDEV, recibo atómico y launcher de catálogo requieren autorización separada.');
  } finally { await client.end().catch(() => undefined); }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [flag, source, ...extra] = process.argv.slice(2);
  if (flag !== '--check' || !source || extra.length) {
    console.error('Uso: catalog-preflight.ts --check <checkout-principal>. Solo lectura; no admite apply/serve.'); process.exitCode = 1;
  } else await catalogPreflight(resolve(source)).catch(() => {
    console.error(`CATALOG_PREFLIGHT_BLOCKED phase=${phase}: no se confirmaron precondiciones. No aplicar ni adoptar objetos existentes; sin detalles privados.`); process.exitCode = 1;
  });
}
