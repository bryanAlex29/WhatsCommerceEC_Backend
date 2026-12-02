import { readFileSync } from 'node:fs';
import { checkHistoricalSql, renderCatalogSchema } from './render-catalog-sql.js';

const ddl = 'CREATE TABLE "app_private"."category" (id UUID);\nCREATE TABLE "app_private"."product" (id UUID);';
describe('Catálogo incremental offline, sin DB', () => {
  it('conserva SHA256 de todos los SQL000–008, incluido007 solo histórico', () => {
    expect(() => checkHistoricalSql()).not.toThrow();
  });
  it('baseline conserva exactamente diez modelos; esquema vigente añade solo Category/Product', () => {
    const names = (file: string) => [...readFileSync(new URL(`../prisma/${file}`, import.meta.url), 'utf8').matchAll(/^model (\w+) \{/gm)].map(m => m[1]);
    const baseline = names('baseline.prisma'); const current = names('schema.prisma');
    expect(baseline).toHaveLength(10);
    expect(current.filter(name => !baseline.includes(name))).toEqual(['Category', 'Product']);
    expect(baseline.filter(name => !current.includes(name))).toEqual([]);
  });
  it('solo encapsula las dos tablas nuevas bajo owner restringido', () => {
    const result = renderCatalogSchema(ddl);
    expect(result).toContain('SET LOCAL ROLE wc_data_owner;');
    expect(result).toContain(ddl);
    expect(result.endsWith('COMMIT;\n')).toBe(true);
  });
  it.each(['DROP TABLE "app_private"."company";', 'ALTER TABLE "app_private"."company" ADD COLUMN x TEXT;',
    'CREATE TABLE "app_private"."extra" (id UUID);', 'CREATE TYPE "app_private"."extra" AS ENUM (\'x\');',
    'CREATE INDEX "extra" ON "app_private"."company"("id");', 'GRANT SELECT ON app_private.product TO wc_tenant;',
    'UPDATE app_private.company SET trade_name=\'x\';',
  ])('rechaza diff que sale del incremento: %s', unexpected => {
    expect(() => renderCatalogSchema(`${ddl}\n${unexpected}`)).toThrow(/fuera del incremento/);
  });
  it('no admite incremento vacío ni una sola tabla', () => {
    expect(() => renderCatalogSchema('')).toThrow();
    expect(() => renderCatalogSchema('CREATE TABLE "app_private"."product" (id UUID);')).toThrow();
  });
});
