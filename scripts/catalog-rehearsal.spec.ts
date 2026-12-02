import { readFileSync } from 'node:fs';
import { catalogBundle, catalogStructure } from './catalog-rehearsal.js';

describe('Ensayo de catálogo solo en clon, sin ejecutar operaciones DEV', () => {
  it('agrupa009/010 en una sola transacción sin incluir SQL007', () => {
    const bundle = catalogBundle();
    expect(Object.keys(bundle.checksums)).toEqual(['009_catalog_schema.sql', '010_catalog_access.sql']);
    expect(Object.values(bundle.checksums).every(hash => /^[a-f0-9]{64}$/.test(hash))).toBe(true);
    expect(bundle.sql.startsWith('BEGIN;')).toBe(true); expect(bundle.sql.endsWith('COMMIT;')).toBe(true);
    expect(bundle.sql).toContain('RESET ROLE;');
    expect(bundle.sql).not.toContain('invitation_emit');
  });
  it('incluye condiciones de seguridad, tablas vacías y grants mínimos', () => {
    for (const expected of ['relforcerowsecurity', 'prosecdef', 'wc_tenant_owner', 'deny_runtime_all', 'has_table_privilege', 'has_function_privilege',
      'product_company_id_category_id_fkey', 'product_price_check', 'product_company_id_code_key']) expect(catalogStructure).toContain(expected);
  });
  it('conexión a DEV es readonly y el SQL de ensayo solo llega al callback del clon', () => {
    const source = readFileSync(new URL('./catalog-rehearsal.ts', import.meta.url), 'utf8');
    expect(source).toContain("SET default_transaction_read_only=on");
    expect(source).toContain('afterRestore: psql => { rehearsal = rehearseCatalog(psql); }');
    expect(source).toContain("flag !== '--backup-rehearse-only'");
    expect(source).not.toContain('client.query(bundle.sql)');
    expect(source).not.toContain('app.listen(');
  });
});
