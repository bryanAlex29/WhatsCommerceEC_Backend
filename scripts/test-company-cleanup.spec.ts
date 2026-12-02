import { isAuthFixture } from './test-company-audit.js';
import { cleanupSql } from './test-company-cleanup.js';

const id = '11111111-1111-4111-8111-111111111111';
const fixture = { id, trade_name: `SYNTHETIC auth-real ${id}`, legal_name: 'SYNTHETIC fixture test/auth-real.ts',
  tax_address: 'SYNTHETIC TEST ONLY', contact_email: `auth-check-${id}@example.test`, contact_phone: '+593999999999' };
it('requiere huella completa del fixture, no una palabra SYNTHETIC', () => {
  expect(isAuthFixture(fixture)).toBe(true);
  for (const patch of [{ trade_name: 'SYNTHETIC tienda' }, { legal_name: 'Negocio registrado' }, { contact_email: 'real@example.test' }, { tax_address: 'Quito' }, { contact_phone: '+593111111111' }]) {
    expect(isAuthFixture({ ...fixture, ...patch })).toBe(false);
  }
  expect(isAuthFixture({ ...fixture, trade_name: `SYNTHETIC page ${id} 20`, legal_name: 'SYNTHETIC pagination' })).toBe(true);
});
it('borrado porIDs exactos y soloempresa/membership; protege todaslasotras tablas ycredenciales', () => {
  const sql = cleanupSql([id], 1, [{ schema: 'app_private', table: 'company' }, { schema: 'app_private', table: 'app_user' }]);
  expect(sql).toContain('DELETE FROM app_private.membership WHERE company_id=ANY(');
  expect(sql).toContain('DELETE FROM app_private.company WHERE id=ANY(');
  expect(sql).not.toMatch(/DELETE FROM app_private\.(?:app_user|app_session|invitation|product|category)/);
  expect(sql).not.toMatch(/\bTRUNCATE\b|\bCASCADE\b/);
  expect(sql).toContain('previous IS DISTINCT FROM after_data');
  expect(sql).toContain('dependent records preserved');
  expect(sql).toContain('unreviewed relationship');
});
it('rechaza identificaciónvacía/UUIDmalformado/SQLinjectionytablasnocontroladas', () => {
  for (const ids of [[], ["'; DELETE FROM app_private.company;--"], [id, id]]) expect(() => cleanupSql(ids, 0, [{ schema: 'app_private', table: 'company' }])).toThrow();
  expect(() => cleanupSql([id], 1, [{ schema: 'public', table: 'company' }])).toThrow();
});
