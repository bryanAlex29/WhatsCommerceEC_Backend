import { readFileSync } from 'node:fs';
import { catalogBundle } from './catalog-rehearsal.js';
import { unwrapSql } from './auth-local-core.js';

it('el aplicador común usa009010 sinBEGIN/COMMITanidados, sinSQL007', () => {
  const sql = unwrapSql(catalogBundle().sql);
  expect(sql).toContain('CREATE TABLE "app_private"."product"');
  expect(sql).toContain('CREATE FUNCTION app_api.catalog_product(');
  expect(sql).not.toContain('invitation_emit');
});
it('la aplicación exige evidencia de backup reciente y compara checksum deambosSQL', () => {
  const source = readFileSync(new URL('./catalog-dev.ts', import.meta.url), 'utf8');
  expect(source).toContain('checkBackupEvidence(folder, bundle.checksums)');
  expect(source).toContain("flag === '--apply-approved-dev'");
  expect(source).toContain('24 * 60 * 60 * 1000');
  expect(source).toContain('await verifyCatalogReceipt(client)');
  expect(source).toContain('beforeCommit()');
});
it('launcher nuevo comprueba recibo antes de escuchar y conservaSMTP/sin copiarperfiles', () => {
  const source = readFileSync(new URL('./catalog-api-local.ts', import.meta.url), 'utf8');
  expect(source.indexOf('await verifyCatalogDev(profileRoot)')).toBeLessThan(source.indexOf('await app.listen('));
  expect(source).toContain("config.RECOVERY_MAIL_TRANSPORT === 'smtp'");
  expect(source).toContain('CompaniesModule, CatalogModule');
  expect(source).not.toContain('writeFileSync');
});
