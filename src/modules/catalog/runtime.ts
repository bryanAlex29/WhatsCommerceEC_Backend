import { Injectable, Optional } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import type { Environment } from '../../config/environment.js';
import { unavailable } from '../auth/errors.js';
import type { CatalogPort } from './ports.js';

/** Lazy, disabled by default. Never migrates, creates users or connects at boot. */
@Injectable()
export class CatalogRuntime implements OnModuleDestroy {
  private initialization?: Promise<CatalogPort>;
  private close?: () => Promise<void>;
  constructor(@Optional() private readonly config?: ConfigService<Environment, true>) {}
  ready(): Promise<CatalogPort> {
    if (this.config?.get('CATALOG_ENABLED', { infer: true }) !== true) unavailable();
    return this.initialization ??= this.build();
  }
  async onModuleDestroy(): Promise<void> {
    await this.initialization?.catch(() => undefined);
    await this.close?.();
  }
  private async build(): Promise<CatalogPort> {
    const url = this.config?.get('AUTH_TENANT_DATABASE_URL', { infer: true });
    const key = this.config?.get('AUTH_CURSOR_KEY', { infer: true });
    if (!url || !key) return unavailable();
    const { PrismaClient } = await import('../../generated/prisma/client.js');
    const { PrismaCatalogPort } = await import('./persistence.js');
    const pool = new Pool({ connectionString: url, max: 4, connectionTimeoutMillis: 3000,
      idleTimeoutMillis: 10000, statement_timeout: 4000, query_timeout: 5000 });
    pool.on('error', () => { /* Never expose driver diagnostics or private configuration. */ });
    const prisma = new PrismaClient({ adapter: new PrismaPg(pool, { schema: 'app_private',
      onConnectionError: () => {}, onPoolError: () => {} }), log: [], errorFormat: 'minimal' });
    this.close = async () => { try { await prisma.$disconnect(); } finally { await pool.end(); } };
    return new PrismaCatalogPort(prisma, Buffer.from(key, 'base64url'));
  }
}
