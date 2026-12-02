/** DEV smoke without real users, session creation, commercial reads/writes or mail. */
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { gate } from './auth-local-core.js';
import { recoveryConfig } from './recovery-config.js';
import { platformProfile } from './companies-local.js';
import { verifyCatalogDev } from './catalog-dev.js';
import { validateEnvironment } from '../src/config/environment.js';
import { CatalogRuntime } from '../src/modules/catalog/runtime.js';

async function smoke(): Promise<void> {
  const [source, port, ...extra] = process.argv.slice(2); gate(source && !extra.length && ['3000', '3001'].includes(port ?? ''));
  const root = resolve(source); await verifyCatalogDev(root);
  const { config: recovery } = recoveryConfig(root, false);
  const config = validateEnvironment({ ...recovery, CORS_ORIGINS: recovery.CORS_ORIGINS.join(','),
    ...platformProfile(readFileSync(resolve(root, '.env.companies-dev'), 'utf8')), CATALOG_ENABLED: 'true', PORT: port });
  const runtime = new CatalogRuntime(new ConfigService(config));
  try {
    const catalog = await runtime.ready(); const principal = { userId: randomUUID(), sessionId: randomUUID() }; const company = randomUUID();
    for (const work of [() => catalog.products(principal, company, { status: 'active' }), () => catalog.categories(principal, company),
      () => catalog.product(principal, company, randomUUID())]) {
      let denied = false;
      try { await work(); } catch (error) { denied = !!error && typeof error === 'object' && 'code' in error && error.code === 'UNAUTHENTICATED'; }
      gate(denied);
    }
  } finally { await runtime.onModuleDestroy(); }
  const base = `http://127.0.0.1:${port}/api/companies/${randomUUID()}`;
  const paths: Array<[string, string, unknown?]> = [
    ['/products', 'GET'], [`/products/${randomUUID()}`, 'GET'], ['/products', 'POST', {}],
    [`/products/${randomUUID()}`, 'PATCH', {}], [`/products/${randomUUID()}/deactivate`, 'POST'],
    ['/categories', 'GET'], ['/categories', 'POST', {}], [`/categories/${randomUUID()}`, 'PATCH', {}],
  ];
  for (const [path, method, body] of paths) {
    const response = await fetch(`${base}${path}`, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10000) });
    gate(response.status === 401 && response.headers.get('cache-control') === 'no-store');
  }
  console.log(`CATALOG_DEV_SMOKE_OK port=${port} routes8=true authRequired=true runtimePrismaTenant=true receipt=true noRealUsers=true noWrites=true noEmail=true`);
}
await smoke().catch(() => { console.error('CATALOG_DEV_SMOKE_FAILED; sin detalles privados.'); process.exitCode = 1; });
