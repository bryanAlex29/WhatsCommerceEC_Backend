import { Controller, Get, Header, HttpCode, Module, Param, Patch, Post, Req, UseFilters } from '@nestjs/common';
import { AuthModule, AuthExceptionFilter } from '../auth/auth.module.js';
import { AuthRuntime } from '../auth/runtime.js';
import type { AuthRequest } from '../auth/strict-json.js';
import { cursorQuery } from '../companies/input.js';
import { catalogIdentifier, categoryInput, categoryQuery, productInput, productQuery } from './input.js';
import { CatalogRuntime } from './runtime.js';

@Controller('companies/:companyId')
@UseFilters(AuthExceptionFilter)
export class CatalogController {
  constructor(private readonly auth: AuthRuntime, private readonly runtime: CatalogRuntime) {}
  private async context(request: AuthRequest, cid: string) {
    const { service } = await this.auth.ready();
    const principal = await service.authenticate(typeof request.headers.authorization === 'string' ? request.headers.authorization : undefined);
    const port = await this.runtime.ready();
    return { principal, port, companyId: catalogIdentifier(cid, 'companyId') };
  }
  @Get('products') @Header('Cache-Control', 'no-store')
  async products(@Req() request: AuthRequest, @Param('companyId') cid: string) {
    const { principal, port, companyId } = await this.context(request, cid);
    return port.products(principal, companyId, productQuery(request.url ?? '/'));
  }
  @Get('products/:productId') @Header('Cache-Control', 'no-store')
  async product(@Req() request: AuthRequest, @Param('companyId') cid: string, @Param('productId') rid: string) {
    const { principal, port, companyId } = await this.context(request, cid);
    cursorQuery(request.url ?? '/', false);
    return port.product(principal, companyId, catalogIdentifier(rid, 'productId'));
  }
  @Post('products') @HttpCode(201) @Header('Cache-Control', 'no-store')
  async createProduct(@Req() request: AuthRequest, @Param('companyId') cid: string) {
    const { principal, port, companyId } = await this.context(request, cid);
    cursorQuery(request.url ?? '/', false);
    return port.createProduct(principal, companyId, productInput(request.body, false));
  }
  @Patch('products/:productId') @Header('Cache-Control', 'no-store')
  async patchProduct(@Req() request: AuthRequest, @Param('companyId') cid: string, @Param('productId') rid: string) {
    const { principal, port, companyId } = await this.context(request, cid);
    cursorQuery(request.url ?? '/', false);
    return port.patchProduct(principal, companyId, catalogIdentifier(rid, 'productId'), productInput(request.body, true));
  }
  @Post('products/:productId/deactivate') @HttpCode(200) @Header('Cache-Control', 'no-store')
  async deactivateProduct(@Req() request: AuthRequest, @Param('companyId') cid: string, @Param('productId') rid: string) {
    const { principal, port, companyId } = await this.context(request, cid);
    cursorQuery(request.url ?? '/', false);
    return port.deactivateProduct(principal, companyId, catalogIdentifier(rid, 'productId'));
  }
  @Get('categories') @Header('Cache-Control', 'no-store')
  async categories(@Req() request: AuthRequest, @Param('companyId') cid: string) {
    const { principal, port, companyId } = await this.context(request, cid);
    return port.categories(principal, companyId, categoryQuery(request.url ?? '/'));
  }
  @Post('categories') @HttpCode(201) @Header('Cache-Control', 'no-store')
  async createCategory(@Req() request: AuthRequest, @Param('companyId') cid: string) {
    const { principal, port, companyId } = await this.context(request, cid);
    cursorQuery(request.url ?? '/', false);
    return port.createCategory(principal, companyId, categoryInput(request.body));
  }
  @Patch('categories/:categoryId') @Header('Cache-Control', 'no-store')
  async patchCategory(@Req() request: AuthRequest, @Param('companyId') cid: string, @Param('categoryId') rid: string) {
    const { principal, port, companyId } = await this.context(request, cid);
    cursorQuery(request.url ?? '/', false);
    return port.patchCategory(principal, companyId, catalogIdentifier(rid, 'categoryId'), categoryInput(request.body));
  }
}
@Module({ imports: [AuthModule], controllers: [CatalogController], providers: [CatalogRuntime] })
export class CatalogModule {}
