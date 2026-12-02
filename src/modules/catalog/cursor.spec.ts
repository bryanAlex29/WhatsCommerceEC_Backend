import { randomBytes } from 'node:crypto';
import { catalogCursor } from './cursor.js';
import type { ProductQuery } from './ports.js';

const companyId = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const principal = { userId: companyId, sessionId: otherId };
const position = { createdAt: '2026-12-01T12:00:00.000Z', id: companyId };

describe('Cursor catálogo: codec criptográfico real, sin DB/autorización', () => {
  const key = randomBytes(32);
  const now = () => 1000000;
  const products = (query: ProductQuery = { status: 'active' }) =>
    catalogCursor(key, companyId, 'COMPANY_ADMIN', { kind: 'products', query }, now);
  it('ida/vuelta ligada a filtros, no contiene texto privado en claro', () => {
    const codec = products({ status: 'active', q: 'synthetic search' });
    const token = codec.encode(position, principal);
    expect(codec.decode(token, principal)).toEqual(position);
    expect(token).not.toContain('synthetic');
    expect(token).not.toContain(companyId);
    expect(codec.encode(position, principal)).not.toBe(token); // independent random nonce
  });
  it('no liga el token mismo ni el orden de propiedades al ámbito', () => {
    const token = products({ status: 'active', q: 'search', categoryId: otherId }).encode(position, principal);
    expect(products({ categoryId: otherId, cursor: token, q: 'search', status: 'active' }).decode(token, principal)).toEqual(position);
  });
  it.each<ProductQuery>([
    { status: 'inactive' }, { status: 'all' }, { status: 'active', q: 'changed' }, { status: 'active', categoryId: otherId },
  ])('no reutiliza continuación con filtros diferentes %j', query => {
    const token = products().encode(position, principal);
    expect(() => products(query).decode(token, principal)).toThrow(expect.objectContaining({ code: 'INVALID_CURSOR' }));
  });
  it('rechaza cambio de empresa, colección, rol vigente, usuario, sesión o clave', () => {
    const token = products().encode(position, principal);
    const codecs = [
      catalogCursor(key, otherId, 'COMPANY_ADMIN', { kind: 'products', query: { status: 'active' } }, now),
      catalogCursor(key, companyId, 'SELLER', { kind: 'products', query: { status: 'active' } }, now),
      catalogCursor(key, companyId, 'COMPANY_ADMIN', { kind: 'categories' }, now),
      catalogCursor(randomBytes(32), companyId, 'COMPANY_ADMIN', { kind: 'products', query: { status: 'active' } }, now),
    ];
    for (const codec of codecs) expect(() => codec.decode(token, principal)).toThrow(expect.objectContaining({ code: 'INVALID_CURSOR' }));
    expect(() => products().decode(token, { ...principal, userId: otherId })).toThrow();
    expect(() => products().decode(token, { ...principal, sessionId: companyId })).toThrow();
  });
  it('vencimiento15min y manipulación no permiten continuar', () => {
    const token = products().encode(position, principal);
    const expired = catalogCursor(key, companyId, 'COMPANY_ADMIN', { kind: 'products', query: { status: 'active' } }, () => now() + 900000);
    expect(() => expired.decode(token, principal)).toThrow(expect.objectContaining({ code: 'INVALID_CURSOR' }));
    const parts = token.split('.');
    parts[2] = `${parts[2]?.[0] === 'A' ? 'B' : 'A'}${parts[2]?.slice(1)}`;
    expect(() => products().decode(parts.join('.'), principal)).toThrow(expect.objectContaining({ code: 'INVALID_CURSOR' }));
  });
});
