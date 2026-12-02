import { jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import type { Client } from 'pg';
import { catalogFiles, catalogInventory, classifyCatalog } from './catalog-preflight.js';

const absent = { tables: 0, functions: 0, policies: 0, receipts: 0 };
describe('Preflight catálogo sin aplicar SQL', () => {
  it('solo ausencia total habilita preparación; no implica migración autorizada', () => {
    expect(classifyCatalog(absent)).toBe('ABSENT');
    expect(catalogFiles).toEqual(['009_catalog_schema.sql', '010_catalog_access.sql']);
  });
  it.each(['tables', 'functions', 'policies', 'receipts'] as const)('residuo %s bloquea adopción/reaplicación', key => {
    expect(classifyCatalog({ ...absent, [key]: 1 })).toBe('BLOCKED_EXISTING_OBJECTS');
  });
  it.each([-1, NaN, Infinity, '0', null, undefined])('metadatos inválidos fallan cerrado %j', value => {
    expect(() => classifyCatalog({ ...absent, tables: value } as never)).toThrow();
  });
  it('inventario solo consulta catálogos PostgreSQL, no filas comerciales ni gateways', async () => {
    const query = jest.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue({ rows: [absent] });
    expect(await catalogInventory({ query } as unknown as Pick<Client, 'query'>)).toEqual(absent);
    const sql = String(query.mock.calls[0]?.[0]);
    expect(sql).toContain('pg_class'); expect(sql).toContain('pg_proc'); expect(sql).toContain('pg_policy');
    expect(sql).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE|GRANT)\b/i);
    expect(sql).not.toMatch(/FROM\s+(?:app_private|app_api)\./i);
  });
  it('fuente CLI impone transacciones readonly y no tiene modo aplicar/backup/serve', () => {
    const source = readFileSync(new URL('./catalog-preflight.ts', import.meta.url), 'utf8');
    expect(source).toContain("SET default_transaction_read_only=on");
    expect(source).toContain('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    expect(source).toContain("flag !== '--check'");
    expect(source).not.toContain('backupAndRestore('); expect(source).not.toContain('unwrapSql(');
  });
});
