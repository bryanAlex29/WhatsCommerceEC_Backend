/** Explicit fixture identification. Read-only by default; never classify by name alone. */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from 'pg';
import { loadProfiles } from './auth-local-core.js';
import { verifyCatalogDev } from './catalog-dev.js';

export interface CompanyFixture {
  id: string; trade_name: string; legal_name: string; tax_address: string; contact_email: string; contact_phone: string;
}
const run = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
export function isAuthFixture(company: CompanyFixture): boolean {
  return ((new RegExp(`^SYNTHETIC auth-real ${run}$`).test(company.trade_name) && company.legal_name === 'SYNTHETIC fixture test/auth-real.ts') ||
    (new RegExp(`^SYNTHETIC page ${run} (?:[0-9]|1[0-9]|20)$`).test(company.trade_name) && company.legal_name === 'SYNTHETIC pagination'))
    && company.tax_address === 'SYNTHETIC TEST ONLY' && new RegExp(`^auth-check-${run}@example\\.test$`).test(company.contact_email)
    && company.contact_phone === '+593999999999';
}
export async function auditTestCompanies(client: Client) {
  const companies = await client.query<CompanyFixture>('SELECT id,trade_name,legal_name,tax_address,contact_email,contact_phone FROM app_private.company ORDER BY id');
  const candidates = companies.rows.filter(isAuthFixture); const kept = companies.rows.filter(row => !isAuthFixture(row));
  const ids = candidates.map(row => row.id);
  const dependencies: Record<string, number> = {};
  for (const table of ['membership', 'branch', 'invitation', 'invitation_emission', 'category', 'product']) {
    dependencies[table] = (await client.query(`SELECT count(*)::int n FROM app_private.${table} WHERE company_id=ANY($1::uuid[])`, [ids])).rows[0].n;
  }
  const realLinks = await client.query(`SELECT count(*)::int n FROM app_private.membership m JOIN app_private.app_user u ON u.id=m.user_id
    WHERE m.company_id=ANY($1::uuid[]) AND u.email_normalized !~ $2`, [ids, `^auth-check-${run}@example[.]test$`]);
  const multi = await client.query(`SELECT count(*)::int n FROM (SELECT user_id FROM app_private.membership GROUP BY user_id HAVING count(*)>1) t`);
  return { candidateIds: ids, candidateCount: ids.length, keep: kept.map(row => ({ id: row.id, name: row.trade_name })),
    dependencies, nonSyntheticMemberships: Number(realLinks.rows[0].n), accountsWithMultipleCompanies: Number(multi.rows[0].n) };
}
export async function auditSource(source: string): Promise<void> {
  await verifyCatalogDev(source);
  const profiles = loadProfiles(source); const client = new Client({ connectionString: profiles.admin.AUTH_DEV_ADMIN_URL, connectionTimeoutMillis: 5000 });
  try {
    await client.connect(); await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const audit = await auditTestCompanies(client);
    await client.query('COMMIT');
    console.log(JSON.stringify({ ...audit, candidateIds: undefined, readOnly: true }));
  } finally { await client.end().catch(() => undefined); }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [source, ...extra] = process.argv.slice(2);
  if (!source || extra.length) { console.error('Uso: test-company-audit.ts <checkout-principal>; solo lectura.'); process.exitCode = 1; }
  else await auditSource(resolve(source)).catch(() => { console.error('TEST_COMPANY_AUDIT_BLOCKED; sin detalles privados.'); process.exitCode = 1; });
}
