import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { Principal } from '../auth/crypto.js';
import { AuthError, unavailable } from '../auth/errors.js';
import { uuid } from '../auth/input.js';
import { ScopedPersistence } from '../auth/persistence/adapters.js';
import type { Page } from '../companies/ports.js';
import { catalogCursor } from './cursor.js';
import { catalogPrice } from './input.js';
import type { CatalogPort, Category, CategoryInput, Product, ProductInput, ProductPatch, ProductQuery } from './ports.js';

type Json = Record<string, unknown>;
function object(value: unknown): Json {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return unavailable();
  return value as Json;
}
function text(value: unknown): string { if (typeof value !== 'string') return unavailable(); return value; }
function id(value: unknown): string { const v = text(value); if (!uuid.test(v)) return unavailable(); return v; }
function date(value: unknown): string {
  const v = text(value); const d = new Date(v);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) || !Number.isFinite(d.getTime()) || d.toISOString() !== v) return unavailable();
  return v;
}
const errors: Record<string, number> = {
  UNAUTHENTICATED: 401, SESSION_EXPIRED: 401, SESSION_REVOKED: 401, FORBIDDEN: 403,
  RESOURCE_NOT_FOUND: 404, COMPANY_SUSPENDED: 403, COMPANY_PENDING_ACTIVATION: 403,
  PRODUCT_CODE_ALREADY_EXISTS: 409, VALIDATION_ERROR: 400,
};
function value(rows: unknown): unknown {
  if (!Array.isArray(rows) || rows.length !== 1) return unavailable();
  const result = object(object(rows[0]).result);
  if (result.code !== 'OK') {
    const code = text(result.code); const status = errors[code];
    if (!status) return unavailable();
    throw new AuthError(status, code, code === 'RESOURCE_NOT_FOUND' ? 'Recurso no encontrado' :
      code === 'PRODUCT_CODE_ALREADY_EXISTS' ? 'El código ya está registrado en esta empresa.' :
      code === 'VALIDATION_ERROR' ? 'Revisa los campos enviados.' : 'Solicitud no autorizada');
  }
  return result.value;
}
function category(raw: unknown, cid: string): Category {
  const c = object(raw);
  if (c.companyId !== cid) return unavailable();
  return { id: id(c.id), companyId: cid, name: text(c.name), createdAt: date(c.createdAt), updatedAt: date(c.updatedAt) };
}
function product(raw: unknown, cid: string): Product {
  const p = object(raw);
  if (p.companyId !== cid || typeof p.isActive !== 'boolean') return unavailable();
  // Treat malformed DB output as service failure, never as a caller validation error.
  let price: string;
  try { price = catalogPrice(p.price); } catch { return unavailable(); }
  return { ...category(p, cid), code: text(p.code), categoryId: id(p.categoryId), price,
    description: p.description === null ? null : text(p.description), isActive: p.isActive };
}
function role(raw: unknown): 'COMPANY_ADMIN' | 'SELLER' {
  const r = object(raw).role;
  if (r !== 'COMPANY_ADMIN' && r !== 'SELLER') return unavailable();
  return r;
}
function page<T extends { id: string; createdAt: string }>(raw: unknown, project: (row: unknown) => T,
  codec: ReturnType<typeof catalogCursor>, principal: Principal): Page<T> {
  const p = object(raw);
  if (!Array.isArray(p.items) || p.items.length > 20 || typeof p.hasMore !== 'boolean') return unavailable();
  const items = p.items.map(project);
  if (new Set(items.map(item => item.id)).size !== items.length) return unavailable();
  for (let index = 1; index < items.length; index++) {
    const previous = items[index - 1]!; const current = items[index]!;
    if (previous.createdAt > current.createdAt || (previous.createdAt === current.createdAt && previous.id >= current.id)) return unavailable();
  }
  if (!items.length) {
    if (p.hasMore || p.lastPosition !== null) return unavailable();
    return { items, nextCursor: null };
  }
  const last = object(p.lastPosition); const tail = items[items.length - 1]!;
  if (date(last.createdAt) !== tail.createdAt || id(last.id) !== tail.id || (p.hasMore && items.length !== 20)) return unavailable();
  return { items, nextCursor: p.hasMore ? codec.encode({ createdAt: tail.createdAt, id: tail.id }, principal) : null };
}

/** EXECUTE-only runtime, parameterized SQL and one scoped transaction per call. */
export class PrismaCatalogPort extends ScopedPersistence implements CatalogPort {
  constructor(client: PrismaClient, private readonly key: Uint8Array) { super(client, 'wc_tenant'); }
  products(principal: Principal, cid: string, query: ProductQuery): Promise<Page<Product>> {
    return this.transaction('catalog_products', principal, cid, async tx => {
      // Authorize and lock BEFORE decoding: stale roles/removed membership cannot use a cursor.
      const currentRole = role(value(await tx.$queryRaw`SELECT app_api.catalog_authorize(${principal.userId}::uuid,
        ${principal.sessionId}::uuid,${cid}::uuid) AS result`));
      const codec = catalogCursor(this.key, cid, currentRole, { kind: 'products', query });
      const after = query.cursor === undefined ? undefined : codec.decode(query.cursor, principal);
      return page(value(await tx.$queryRaw`SELECT app_api.catalog_products(${principal.userId}::uuid,${principal.sessionId}::uuid,
        ${cid}::uuid,${query.q ?? null}::text,${query.categoryId ?? null}::uuid,${query.status}::text,
        ${after?.createdAt ?? null}::timestamptz,${after?.id ?? null}::uuid) AS result`), raw => product(raw, cid), codec, principal);
    });
  }
  categories(principal: Principal, cid: string, cursor?: string): Promise<Page<Category>> {
    return this.transaction('catalog_categories', principal, cid, async tx => {
      const currentRole = role(value(await tx.$queryRaw`SELECT app_api.catalog_authorize(${principal.userId}::uuid,
        ${principal.sessionId}::uuid,${cid}::uuid) AS result`));
      const codec = catalogCursor(this.key, cid, currentRole, { kind: 'categories' });
      const after = cursor === undefined ? undefined : codec.decode(cursor, principal);
      return page(value(await tx.$queryRaw`SELECT app_api.catalog_categories(${principal.userId}::uuid,${principal.sessionId}::uuid,
        ${cid}::uuid,${after?.createdAt ?? null}::timestamptz,${after?.id ?? null}::uuid) AS result`), raw => category(raw, cid), codec, principal);
    });
  }
  private productAction(principal: Principal, cid: string, rid: string, action: 'read' | 'create' | 'patch' | 'deactivate',
    data: ProductInput | ProductPatch | null): Promise<Product> {
    return this.transaction(`catalog_product_${action}`, principal, cid, async tx => {
      const p = product(value(await tx.$queryRaw`SELECT app_api.catalog_product(${principal.userId}::uuid,
        ${principal.sessionId}::uuid,${cid}::uuid,${rid}::uuid,${action}::text,${data === null ? null : JSON.stringify(data)}::jsonb) AS result`), cid);
      if (p.id !== rid || (action === 'create' && !p.isActive) || (action === 'deactivate' && p.isActive)) return unavailable();
      return p;
    });
  }
  product(principal: Principal, cid: string, rid: string): Promise<Product> { return this.productAction(principal, cid, rid, 'read', null); }
  createProduct(principal: Principal, cid: string, data: ProductInput): Promise<Product> { return this.productAction(principal, cid, randomUUID(), 'create', data); }
  patchProduct(principal: Principal, cid: string, rid: string, data: ProductPatch): Promise<Product> { return this.productAction(principal, cid, rid, 'patch', data); }
  deactivateProduct(principal: Principal, cid: string, rid: string): Promise<Product> { return this.productAction(principal, cid, rid, 'deactivate', null); }
  private categoryAction(principal: Principal, cid: string, rid: string, action: 'create' | 'patch', data: CategoryInput): Promise<Category> {
    return this.transaction(`catalog_category_${action}`, principal, cid, async tx => {
      const c = category(value(await tx.$queryRaw`SELECT app_api.catalog_category(${principal.userId}::uuid,
        ${principal.sessionId}::uuid,${cid}::uuid,${rid}::uuid,${action}::text,${JSON.stringify(data)}::jsonb) AS result`), cid);
      if (c.id !== rid) return unavailable();
      return c;
    });
  }
  createCategory(principal: Principal, cid: string, data: CategoryInput): Promise<Category> { return this.categoryAction(principal, cid, randomUUID(), 'create', data); }
  patchCategory(principal: Principal, cid: string, rid: string, data: CategoryInput): Promise<Category> { return this.categoryAction(principal, cid, rid, 'patch', data); }
}
