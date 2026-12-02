import { randomBytes } from 'node:crypto';
import { jest } from '@jest/globals';
import { ConfigService } from '@nestjs/config';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { PrismaCatalogPort } from './persistence.js';
import { CatalogRuntime } from './runtime.js';
import { validateEnvironment } from '../../config/environment.js';

const principal = { userId: '11111111-1111-4111-8111-111111111111', sessionId: '22222222-2222-4222-8222-222222222222' };
const cid = '33333333-3333-4333-8333-333333333333';
const rid = '44444444-4444-4444-8444-444444444444';
const stamp = '2026-12-01T12:00:00.000Z';
const product = { id: rid, companyId: cid, categoryId: rid, name: 'Synthetic', code: 'SKU', price: '0.10', description: null, isActive: true, createdAt: stamp, updatedAt: stamp };
const key = randomBytes(32);
function fixture(raw: unknown = { code: 'OK', value: product }, auth: unknown = { code: 'OK', value: { role: 'COMPANY_ADMIN' } }, safe = true) {
  const query = jest.fn<(sql: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>>()
    .mockImplementation(async sql => {
      const statement = sql.join('?');
      if (statement.includes('AS safe')) return [{ safe }];
      if (statement.includes('set_config')) return [];
      return [{ result: statement.includes('catalog_authorize') ? auth : raw }];
    });
  const transaction = jest.fn<(callback: (tx: Prisma.TransactionClient) => Promise<unknown>, options: unknown) => Promise<unknown>>()
    .mockImplementation(callback => callback({ $queryRaw: query } as unknown as Prisma.TransactionClient));
  return { port: new PrismaCatalogPort({ $transaction: transaction } as unknown as PrismaClient, key), query, transaction };
}
describe('Persistencia catálogo simulada (no sustituye PostgreSQL)', () => {
  it('fija rol/contexto y parámetros, nunca concatena entradas como SQL', async () => {
    const f = fixture();
    expect(await f.port.patchProduct(principal, cid, rid, { name: "' OR 1=1" })).toEqual(product);
    expect(f.query.mock.calls[0]?.slice(1)).toEqual(['wc_tenant', 'wc_tenant']);
    expect(f.query.mock.calls[1]?.slice(1)).toEqual([principal.userId, principal.sessionId, cid, 'catalog_product_patch']);
    expect(f.query.mock.calls[2]?.slice(1)).toEqual([principal.userId, principal.sessionId, cid, rid, 'patch', '{"name":"\' OR 1=1"}']);
    expect(f.transaction.mock.calls[0]?.[1]).toEqual({ isolationLevel: 'ReadCommitted', maxWait: 3000, timeout: 5000 });
  });
  it.each(['SESSION_REVOKED', 'RESOURCE_NOT_FOUND', 'COMPANY_SUSPENDED'])('autoriza en DB antes de decodificar cursor: %s', code => {
    const f = fixture(undefined, { code });
    return expect(f.port.products(principal, cid, { status: 'active', cursor: 'invalid' })).rejects.toMatchObject({ code });
  });
  it('decodificación inválida tras autorización no llama listado', async () => {
    const f = fixture();
    await expect(f.port.products(principal, cid, { status: 'active', cursor: 'invalid' })).rejects.toMatchObject({ code: 'INVALID_CURSOR' });
    expect(f.query).toHaveBeenCalledTimes(3);
  });
  it.each([{ ...product, companyId: rid }, { ...product, price: 0.1 }, { ...product, price: '0.100' },
    { ...product, isActive: 'true' }, { ...product, updatedAt: 'invalid' }, { ...product, id: cid }])('falla cerrado con salida malformada/cruzada %j', p => {
    return expect(fixture({ code: 'OK', value: p }).port.product(principal, cid, rid)).rejects.toMatchObject({ status: 503 });
  });
  it.each([['FORBIDDEN', 403], ['PRODUCT_CODE_ALREADY_EXISTS', 409], ['VALIDATION_ERROR', 400], ['RESOURCE_NOT_FOUND', 404]])('error estable %s', async (code, status) => {
    await expect(fixture({ code }).port.product(principal, cid, rid)).rejects.toMatchObject({ code, status });
  });
  it('driver, rol elevado y error SQL desconocido no filtran diagnósticos', async () => {
    const f = fixture(); f.query.mockRejectedValueOnce(new Error('PRIVATE_SQL_CREDENTIAL'));
    await expect(f.port.product(principal, cid, rid)).rejects.toMatchObject({ status: 503, message: 'Servicio temporalmente no disponible' });
    await expect(fixture(undefined, undefined, false).port.product(principal, cid, rid)).rejects.toMatchObject({ status: 503 });
    await expect(fixture({ code: 'PRIVATE_SQL_CREDENTIAL' }).port.product(principal, cid, rid)).rejects.toMatchObject({ status: 503 });
  });
  it('página vacía válida no genera continuación', async () => {
    expect(await fixture({ code: 'OK', value: { items: [], hasMore: false, lastPosition: null } }).port.products(principal, cid, { status: 'active' }))
      .toEqual({ items: [], nextCursor: null });
  });
  it.each([
    { items: Array(21).fill(product), hasMore: true, lastPosition: null },
    { items: [product], hasMore: true, lastPosition: { createdAt: stamp, id: rid } },
    { items: [product], hasMore: false, lastPosition: { createdAt: stamp, id: cid } },
    { items: [product, product], hasMore: false, lastPosition: { createdAt: stamp, id: rid } },
    { items: [], hasMore: false, lastPosition: { createdAt: stamp, id: rid } },
  ])('rechaza metadatos/páginas inconsistentes %j', page => {
    return expect(fixture({ code: 'OK', value: page }).port.products(principal, cid, { status: 'active' })).rejects.toMatchObject({ status: 503 });
  });
});
describe('Catálogo deshabilitado por defecto y configuración sin secretos', () => {
  it('disabled no inicializa cliente/conexiones, ni requiere URL', async () => {
    const runtime = new CatalogRuntime(new ConfigService({ CATALOG_ENABLED: false }));
    expect(() => runtime.ready()).toThrow(expect.objectContaining({ status: 503 }));
    await runtime.onModuleDestroy();
    expect(validateEnvironment({}).CATALOG_ENABLED).toBeUndefined();
    expect(() => validateEnvironment({ CATALOG_ENABLED: 'true' })).toThrow('CATALOG_ENABLED');
    expect(() => validateEnvironment({ CATALOG_ENABLED: 'yes' })).toThrow('CATALOG_ENABLED');
  });
  it('requiere auth y su pool tenant validado; no acepta rol administrativo', () => {
    const env = { CATALOG_ENABLED: 'true', AUTH_ENABLED: 'true', REDIS_URL: 'redis://localhost:6379',
      AUTH_IDENTITY_DATABASE_URL: 'postgres://wc_identity:synthetic@localhost/isolated',
      AUTH_TENANT_DATABASE_URL: 'postgres://wc_tenant:synthetic@localhost/isolated',
      AUTH_JWT_KEY: randomBytes(32).toString('base64url'), AUTH_CURSOR_KEY: randomBytes(32).toString('base64url'), AUTH_RATE_LIMIT_KEY: randomBytes(32).toString('base64url') };
    expect(validateEnvironment(env).CATALOG_ENABLED).toBe(true);
    expect(() => validateEnvironment({ ...env, AUTH_TENANT_DATABASE_URL: 'postgres://postgres:synthetic@localhost/isolated' })).toThrow('AUTH_TENANT_DATABASE_URL');
    expect(() => validateEnvironment({ ...env, NODE_ENV: 'production' })).toThrow();
  });
});
