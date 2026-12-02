import type { Principal } from '../auth/crypto.js';
import type { Page } from '../companies/ports.js';

/** Technical contract: exact canonical decimal text, never a JS float. USD only. */
export interface ProductInput {
  name: string;
  code: string;
  categoryId: string;
  price: string;
  description: string | null;
}
export type ProductPatch = Partial<ProductInput>;
export interface Product extends ProductInput {
  id: string;
  companyId: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface CategoryInput { name: string }
export interface Category extends CategoryInput {
  id: string;
  companyId: string;
  createdAt: string;
  updatedAt: string;
}
export type ProductStatus = 'active' | 'inactive' | 'all';
export interface ProductQuery {
  q?: string;
  categoryId?: string;
  status: ProductStatus;
  cursor?: string;
}

/**
 * Implementations must reauthorize session, membership,
 * company state and role IN the scoped database transaction, including cursor
 * continuations. PLATFORM_ADMIN alone grants no access. Reads allow members;
 * writes require current COMPANY_ADMIN. Never accept client-provided roles.
 */
export interface CatalogPort {
  products(principal: Principal, companyId: string, query: ProductQuery): Promise<Page<Product>>;
  product(principal: Principal, companyId: string, productId: string): Promise<Product>;
  createProduct(principal: Principal, companyId: string, input: ProductInput): Promise<Product>;
  patchProduct(principal: Principal, companyId: string, productId: string, patch: ProductPatch): Promise<Product>;
  deactivateProduct(principal: Principal, companyId: string, productId: string): Promise<Product>;
  categories(principal: Principal, companyId: string, cursor?: string): Promise<Page<Category>>;
  createCategory(principal: Principal, companyId: string, input: CategoryInput): Promise<Category>;
  patchCategory(principal: Principal, companyId: string, categoryId: string, input: CategoryInput): Promise<Category>;
}
