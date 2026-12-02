import { AuthError } from '../auth/errors.js';
import { uuid, validUnicode } from '../auth/input.js';
import type { CategoryInput, ProductInput, ProductPatch, ProductQuery, ProductStatus } from './ports.js';

// Initial technical limits, documented in the shared contract §8. No stock fields.
export const catalogLimits = { name: 150, code: 64, description: 2000, search: 150 } as const;
type FieldCode = 'REQUIRED' | 'TYPE' | 'LENGTH' | 'FORMAT' | 'PROTECTED_FIELD' | 'EMPTY_PATCH';
function invalid(field?: string, code: FieldCode = 'FORMAT'): never {
  throw new AuthError(400, 'VALIDATION_ERROR', 'Revisa los campos enviados.', field ? [{ field, code }] : undefined);
}
const protectedFields = new Set(['id', 'companyId', 'userId', 'role', 'currency', 'isActive', 'stock', 'quantity', 'createdAt', 'updatedAt']);
function fields(body: unknown, allowed: readonly string[], patch: boolean): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(body))) invalid();
  const input = body as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!allowed.includes(key)) {
    if (protectedFields.has(key)) invalid(key, 'PROTECTED_FIELD');
    invalid(); // Never reflect caller-controlled arbitrary property names.
  }
  if (patch && Object.keys(input).length === 0) invalid('body', 'EMPTY_PATCH');
  return input;
}
function text(value: unknown, field: string, max: number): string {
  if (value === undefined) invalid(field, 'REQUIRED');
  if (typeof value !== 'string') invalid(field, 'TYPE');
  if (!validUnicode(value)) invalid(field);
  const result = value.trim();
  if (!result) invalid(field, 'REQUIRED');
  if ([...result].length > max) invalid(field, 'LENGTH');
  return result;
}
export function catalogIdentifier(value: unknown, field: 'companyId' | 'productId' | 'categoryId'): string {
  if (value === undefined) invalid(field, 'REQUIRED');
  if (typeof value !== 'string') invalid(field, 'TYPE');
  if (!uuid.test(value)) invalid(field);
  return value;
}
/** Decimal(12,2) representation. Reject instead of rounding, trimming or coercing. */
export function catalogPrice(value: unknown): string {
  if (value === undefined) invalid('price', 'REQUIRED');
  if (typeof value !== 'string') invalid('price', 'TYPE');
  if (!/^(?:0|[1-9][0-9]{0,9})\.[0-9]{2}$/.test(value)) invalid('price');
  return value;
}
export function productInput(body: unknown, patch: false): ProductInput;
export function productInput(body: unknown, patch: true): ProductPatch;
export function productInput(body: unknown, patch: boolean): ProductInput | ProductPatch {
  const input = fields(body, ['name', 'code', 'categoryId', 'price', 'description'], patch);
  const output: ProductPatch = {};
  if (!patch || Object.hasOwn(input, 'name')) output.name = text(input.name, 'name', catalogLimits.name);
  if (!patch || Object.hasOwn(input, 'code')) output.code = text(input.code, 'code', catalogLimits.code);
  if (!patch || Object.hasOwn(input, 'categoryId')) output.categoryId = catalogIdentifier(input.categoryId, 'categoryId');
  if (!patch || Object.hasOwn(input, 'price')) output.price = catalogPrice(input.price);
  if (Object.hasOwn(input, 'description')) output.description = input.description === null ? null : text(input.description, 'description', catalogLimits.description);
  if (patch) return output;
  return { name: output.name!, code: output.code!, categoryId: output.categoryId!, price: output.price!, description: output.description ?? null };
}
export function categoryInput(body: unknown): CategoryInput {
  const input = fields(body, ['name'], true);
  return { name: text(input.name, 'name', catalogLimits.name) };
}
function cursor(parameters: URLSearchParams): string | undefined {
  if (!parameters.has('cursor')) return undefined;
  const value = parameters.get('cursor');
  if (!value || value.length > 2048 || !/^[\x21-\x7e]+$/.test(value)) {
    throw new AuthError(400, 'INVALID_CURSOR', 'Cursor inválido');
  }
  return value;
}
function queryParameters(url: string, allowed: readonly string[]): URLSearchParams {
  const parameters = new URL(url, 'http://local.invalid').searchParams;
  for (const key of parameters.keys()) if (!allowed.includes(key) || parameters.getAll(key).length !== 1) invalid();
  return parameters;
}
export function productQuery(url: string): ProductQuery {
  const parameters = queryParameters(url, ['cursor', 'q', 'categoryId', 'status']);
  const status = parameters.get('status') ?? 'active';
  if (!['active', 'inactive', 'all'].includes(status)) invalid('status');
  const output: ProductQuery = { status: status as ProductStatus };
  if (parameters.has('q')) output.q = text(parameters.get('q'), 'q', catalogLimits.search);
  if (parameters.has('categoryId')) output.categoryId = catalogIdentifier(parameters.get('categoryId'), 'categoryId');
  const continuation = cursor(parameters);
  if (continuation !== undefined) output.cursor = continuation;
  return output;
}
export function categoryQuery(url: string): string | undefined {
  return cursor(queryParameters(url, ['cursor']));
}
