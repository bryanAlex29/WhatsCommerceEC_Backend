import { CompanyCursor } from '../auth/cursor.js';
import type { ProductQuery } from './ports.js';

type Role = 'COMPANY_ADMIN' | 'SELLER';
type Collection = { kind: 'products'; query: ProductQuery } | { kind: 'categories' };

/**
 * Reuses the approved AES-GCM codec. Call only after current DB authorization;
 * role MUST come from the membership, not from JWT/client/query parameters.
 * Fixed tuple encoding avoids scope collisions and ignores the cursor itself.
 */
export function catalogCursor(key: Uint8Array, companyId: string, role: Role,
  collection: Collection, now?: () => number): Pick<CompanyCursor, 'encode' | 'decode'> {
  const scope = JSON.stringify(['catalog', 1, companyId, role, collection.kind,
    ...(collection.kind === 'products' ? [collection.query.q ?? null, collection.query.categoryId ?? null, collection.query.status] : [])]);
  return new CompanyCursor(key, now, scope);
}
