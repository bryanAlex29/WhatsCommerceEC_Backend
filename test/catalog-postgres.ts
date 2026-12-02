/** PostgreSQL17/Prisma reales en contenedor efímero NUEVO; nunca lee perfiles/volúmenes DEV. */
import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { PrismaCatalogPort } from '../src/modules/catalog/persistence.js';
import type { ProductInput } from '../src/modules/catalog/ports.js';
import type { Principal } from '../src/modules/auth/crypto.js';
import { checkHistoricalSql, checkCatalogSchema } from '../scripts/render-catalog-sql.js';
import { catalogInventory, classifyCatalog } from '../scripts/catalog-preflight.js';
import { rehearseCatalog } from '../scripts/catalog-rehearsal.js';

const name = `wc-catalog-test-${randomUUID().slice(0, 8)}`;
const password = randomBytes(32).toString('base64url');
const runtimePassword = randomBytes(32).toString('base64url');
const pools: Pool[] = []; const clients: PrismaClient[] = [];
let started = false; let step = 'start'; let count = 0;
const check = (condition: unknown, label: string) => { step = label; assert.ok(condition, label); count++; };
async function rejected(work: Promise<unknown>, code: string, label: string) {
  step = label;
  await assert.rejects(work, (error: unknown) => !!error && typeof error === 'object' && 'code' in error && error.code === code); count++;
}
try {
  checkCatalogSchema();
  execFileSync('docker', ['run', '--rm', '-d', '--name', name, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_PASSWORD', 'postgres:17-alpine'],
    { env: { ...process.env, POSTGRES_PASSWORD: password }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 }); started = true;
  const binding = execFileSync('docker', ['port', name, '5432/tcp'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const match = /^127\.0\.0\.1:(\d+)$/.exec(binding); assert.ok(match);
  const options = { host: '127.0.0.1', port: Number(match[1]), database: 'postgres', password, connectionTimeoutMillis: 2000 };
  const admin = new Pool({ ...options, user: 'postgres', max: 4 }); pools.push(admin);
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    try { await admin.query('SELECT 1'); ready = true; break; } catch { await setTimeout(250); }
  }
  assert.ok(ready);
  check(classifyCatalog(await catalogInventory(admin)) === 'ABSENT', 'preflight_metadata_ausente_solo_lectura');
  // 007 is intentionally absent: invitations remain retired.
  for (const file of ['000_roles.sql', '001_schema.sql', '002_constraints.sql', '003_rls.sql', '004_auth_context.sql',
    '005_password_recovery.sql', '006_companies.sql', '008_recovery_steps.sql']) {
    step = `apply_${file}`; await admin.query(readFileSync(new URL(`../prisma/sql/${file}`, import.meta.url), 'utf8'));
  }
  step = 'rehearse_new_sql_atomic';
  const rehearsed = rehearseCatalog(sql => execFileSync('docker', ['exec', '-i', name, 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres'],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 60000 }).trim());
  check(rehearsed.priorTables > 0, 'ensayo_atomico_preserva_tablas_roles_y_acl');
  check(classifyCatalog(await catalogInventory(admin)) === 'BLOCKED_EXISTING_OBJECTS', 'preflight_bloquea_catalogo_existente_no_adopta');
  await admin.query(`ALTER ROLE wc_tenant LOGIN PASSWORD '${runtimePassword}'`);
  const tenantPool = new Pool({ ...options, user: 'wc_tenant', password: runtimePassword, max: 4 }); pools.push(tenantPool);
  function runtime(pool: Pool) {
    const client = new PrismaClient({ adapter: new PrismaPg(pool, { schema: 'app_private', onConnectionError: () => {}, onPoolError: () => {} }), log: [], errorFormat: 'minimal' });
    clients.push(client); return client;
  }
  const client = runtime(tenantPool); const port = new PrismaCatalogPort(client, randomBytes(32));
  async function identity(index: number, platform = false): Promise<Principal> {
    const uid = randomUUID(); const sid = randomUUID(); const connection = await admin.connect();
    try {
      await connection.query('BEGIN');
      await connection.query('INSERT INTO app_private.app_user(id,email_normalized,password_hash) VALUES($1,$2,$3)', [uid, `synthetic-${index}@example.test`, '$argon2id$v=19$synthetic-only']);
      if (platform) await connection.query('INSERT INTO app_private.platform_admin(user_id) VALUES($1)', [uid]);
      await connection.query(`INSERT INTO app_private.app_session(id,user_id,created_at,absolute_expires_at)
        VALUES($1,$2,CASE WHEN $3 THEN clock_timestamp()-interval '2 days' ELSE clock_timestamp() END,
          CASE WHEN $3 THEN clock_timestamp()-interval '1 day' ELSE clock_timestamp()+interval '1 day' END)`, [sid, uid, index === 6]);
      await connection.query('INSERT INTO app_private.refresh_token_history(id,session_id,generation,token_hash,issued_at) VALUES($1,$2,1,$3,clock_timestamp())', [randomUUID(), sid, randomBytes(32)]);
      await connection.query('COMMIT');
    } catch (error) { await connection.query('ROLLBACK'); throw error; } finally { connection.release(); }
    return { userId: uid, sessionId: sid };
  }
  async function company(ruc: string, active = true): Promise<string> {
    const cid = randomUUID();
    await admin.query(`INSERT INTO app_private.company(id,trade_name,legal_name,ruc,tax_address,contact_email,contact_phone,status,activated_at)
      VALUES($1,'Synthetic','Synthetic',$2,'Synthetic','synthetic@example.test','+593999999999',$3::app_private.company_status,
        CASE WHEN $3::app_private.company_status='ACTIVE' THEN clock_timestamp() ELSE NULL END)`,
    [cid, ruc, active ? 'ACTIVE' : 'PENDING_ACTIVATION']);
    return cid;
  }
  async function membership(p: Principal, cid: string, role: 'COMPANY_ADMIN' | 'SELLER') {
    await admin.query('INSERT INTO app_private.membership(id,user_id,company_id,role) VALUES($1,$2,$3,$4)', [randomUUID(), p.userId, cid, role]);
  }
  step = 'fixtures';
  const a = await company('1234567890123'); const b = await company('1234567890124'); const pending = await company('1234567890125', false);
  const ca = await identity(1); const seller = await identity(2); const outsider = await identity(3); const platform = await identity(4, true);
  const revoked = await identity(5); const expired = await identity(6);
  for (const cid of [a, b, pending]) await membership(ca, cid, 'COMPANY_ADMIN');
  await membership(seller, a, 'SELLER'); await membership(revoked, a, 'COMPANY_ADMIN');
  await membership(expired, a, 'COMPANY_ADMIN');
  await admin.query('UPDATE app_private.app_session SET revoked_at=clock_timestamp() WHERE id=$1', [revoked.sessionId]);

  step = 'categories';
  const cat = await port.createCategory(ca, a, { name: 'Categoría sintética' });
  const catB = await port.createCategory(ca, b, { name: 'Categoría sintética' });
  check(cat.companyId === a && catB.companyId === b, 'categorias_por_empresa');
  check((await port.createCategory(ca, a, { name: cat.name })).id !== cat.id, 'categoria_nombre_sin_unicidad_inventada');
  check((await port.patchCategory(ca, a, cat.id, { name: 'Cambio' })).name === 'Cambio', 'editar_categoria');
  check((await port.categories(seller, a)).items.length === 2, 'vendedor_consulta_categorias');
  await rejected(port.createCategory(seller, a, { name: 'No' }), 'FORBIDDEN', 'vendedor_no_crea_categoria');
  await rejected(port.patchCategory(seller, a, cat.id, { name: 'No' }), 'FORBIDDEN', 'vendedor_no_edita_categoria');
  await rejected(port.patchCategory(ca, a, catB.id, { name: 'No' }), 'RESOURCE_NOT_FOUND', 'categoria_ajena404');

  step = 'products';
  const input: ProductInput = { name: 'Producto sintético', code: 'SKU-01', categoryId: cat.id, price: '12.50', description: null };
  const probe = await tenantPool.connect();
  try {
    step = 'sql_product_create';
    await probe.query('BEGIN');
    await probe.query(`SELECT set_config('wc.user_id',$1,true),set_config('wc.session_id',$2,true),set_config('wc.company_id',$3,true),
      set_config('wc.operation','catalog_product_create',true),set_config('wc.tx_marker',txid_current()::text,true)`, [ca.userId, ca.sessionId, a]);
    const raw = await probe.query('SELECT app_api.catalog_product($1,$2,$3,$4,$5,$6::jsonb) AS result',
      [ca.userId, ca.sessionId, a, randomUUID(), 'create', JSON.stringify(input)]);
    check(raw.rows[0].result.code === 'OK', 'gateway_producto_real');
  } finally { await probe.query('ROLLBACK'); probe.release(); }
  const p = await port.createProduct(ca, a, input);
  check(p.companyId === a && p.isActive && p.price === '12.50' && p.description === null, 'alta_producto_precio_exacto');
  check((await port.product(seller, a, p.id)).id === p.id, 'vendedor_consulta_detalle');
  const pb = await port.createProduct(ca, b, { ...input, categoryId: catB.id });
  check(pb.code === p.code, 'mismo_codigo_otra_empresa');
  await rejected(port.createProduct(ca, a, input), 'PRODUCT_CODE_ALREADY_EXISTS', 'codigo_duplicado_conflicto');
  const race = await Promise.allSettled([1, 2].map(() => port.createProduct(ca, a, { ...input, code: 'RACE' })));
  check(race.filter(r => r.status === 'fulfilled').length === 1, 'codigo_concurrente_un_alta');
  check(race.some(r => r.status === 'rejected' && r.reason.code === 'PRODUCT_CODE_ALREADY_EXISTS'), 'codigo_concurrente_conflicto');
  const variant = await port.createProduct(ca, a, { ...input, code: 'sku-01' });
  check(variant.code !== p.code, 'codigo_exacto_sin_casefold');
  await rejected(port.patchProduct(ca, a, variant.id, { code: p.code, name: 'No parcial' }), 'PRODUCT_CODE_ALREADY_EXISTS', 'patch_codigo_duplicado_conflicto');
  check((await port.product(ca, a, variant.id)).name === variant.name, 'conflicto_patch_rollback_atomico');
  const changed = await port.patchProduct(ca, a, p.id, { price: '0.01', description: 'Descripción' });
  check(changed.name === p.name && changed.code === p.code && changed.price === '0.01' && changed.description === 'Descripción', 'patch_preserva_omitidos_y_dinero');
  check((await port.patchProduct(ca, a, p.id, { description: null })).description === null, 'descripcion_nullable');
  for (const action of [() => port.createProduct(seller, a, { ...input, code: 'NO' }), () => port.patchProduct(seller, a, p.id, { name: 'No' }), () => port.deactivateProduct(seller, a, p.id)]) {
    await rejected(action(), 'FORBIDDEN', 'vendedor_no_escribe_producto');
  }
  await rejected(port.product(ca, a, pb.id), 'RESOURCE_NOT_FOUND', 'producto_ajeno404');
  await rejected(port.product(ca, a, randomUUID()), 'RESOURCE_NOT_FOUND', 'producto_inexistente_mismo404');
  await rejected(port.patchProduct(ca, a, pb.id, { name: 'No' }), 'RESOURCE_NOT_FOUND', 'patch_producto_ajeno404');
  await rejected(port.deactivateProduct(ca, a, pb.id), 'RESOURCE_NOT_FOUND', 'desactivar_producto_ajeno404');
  await rejected(port.createProduct(ca, a, { ...input, code: 'CROSS', categoryId: catB.id }), 'RESOURCE_NOT_FOUND', 'alta_relacion_cruzada404');
  await rejected(port.patchProduct(ca, a, p.id, { categoryId: catB.id }), 'RESOURCE_NOT_FOUND', 'patch_relacion_cruzada404');
  check((await port.product(ca, a, p.id)).categoryId === cat.id, 'rechazo_relacion_sin_mutacion');
  for (const patch of [{ price: '-1.00' }, { price: '0.001' }, { price: '1e2' }, { price: 1.5 }, { price: '10000000000.00' }, { price: '1.00\n' }, { companyId: b }, { isActive: true }, {}]) {
    await rejected(port.patchProduct(ca, a, p.id, patch as never), 'VALIDATION_ERROR', 'sql_rechaza_patch_invalido_sin_controlador');
  }
  check((await port.product(ca, a, p.id)).price === '0.01', 'invalidos_no_redondean_ni_mutan');
  for (const [principal, cid, code] of [[outsider, a, 'RESOURCE_NOT_FOUND'], [outsider, randomUUID(), 'RESOURCE_NOT_FOUND'],
    [platform, a, 'RESOURCE_NOT_FOUND'], [ca, pending, 'COMPANY_PENDING_ACTIVATION'], [revoked, a, 'SESSION_REVOKED'], [expired, a, 'SESSION_EXPIRED']] as const) {
    await rejected(port.products(principal, cid, { status: 'active' }), code, `autoriza_${code}`);
  }
  // A platform privilege plus an independent seller membership is only seller.
  await membership(platform, a, 'SELLER');
  check((await port.product(platform, a, p.id)).id === p.id, 'plataforma_pertenencia_independiente_consulta');
  await rejected(port.patchProduct(platform, a, p.id, { name: 'No' }), 'FORBIDDEN', 'plataforma_no_eleva_rol_empresarial');

  step = 'deactivate';
  const inactive = await port.deactivateProduct(ca, a, p.id);
  check(!inactive.isActive && inactive.id === p.id, 'desactivar_sin_borrar');
  check((await port.deactivateProduct(ca, a, p.id)).updatedAt === inactive.updatedAt, 'desactivar_idempotente');
  check(!(await port.products(ca, a, { status: 'active' })).items.some(item => item.id === p.id), 'inactivo_fuera_activos');
  check((await port.products(ca, a, { status: 'inactive' })).items[0]?.id === p.id, 'consulta_inactivos');
  check((await port.product(seller, a, p.id)).isActive === false, 'detalle_inactivo_sin_borrado');
  await port.createProduct(ca, a, { ...input, code: 'LITERAL%_', name: "Literal %_ ' OR 1=1" });
  check((await port.products(ca, a, { status: 'all', q: '%_' })).items.length === 1, 'busqueda_literal_no_wildcards');
  check((await port.products(ca, a, { status: 'all', q: 'SKU-' })).items.length === 2, 'busqueda_nombre_codigo_sin_case');
  await rejected(port.products(ca, a, { status: 'all', categoryId: catB.id }), 'RESOURCE_NOT_FOUND', 'filtro_categoria_ajena404');

  step = 'pagination';
  await admin.query(`INSERT INTO app_private.product(id,company_id,name,code,category_id,price,created_at,updated_at)
    SELECT gen_random_uuid(),$1,'Synthetic','PAGE-'||g,$2,0.10,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z' FROM generate_series(1,45) g`, [a, cat.id]);
  await admin.query(`INSERT INTO app_private.category(id,company_id,name,created_at,updated_at)
    SELECT gen_random_uuid(),$1,'Synthetic','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z' FROM generate_series(1,45)`, [a]);
  const first = await port.products(ca, a, { status: 'active', q: 'PAGE-' });
  check(first.items.length === 20 && !!first.nextCursor, 'pagina20');
  const second = await port.products(ca, a, { status: 'active', q: 'PAGE-', cursor: first.nextCursor! });
  check(second.items.length === 20 && !!second.nextCursor && !second.items.some(item => first.items.some(f => f.id === item.id)), 'segunda_pagina20_desempate');
  const last = await port.products(ca, a, { status: 'active', q: 'PAGE-', cursor: second.nextCursor! });
  check(last.items.length === 5 && last.nextCursor === null, 'pagina_final5');
  const cats = await port.categories(ca, a);
  check(cats.items.length === 20 && !!cats.nextCursor, 'categorias_pagina20');
  for (const query of [{ status: 'all' }, { status: 'active', q: 'otro' }, { status: 'active', q: 'PAGE-', categoryId: cat.id }] as const) {
    await rejected(port.products(ca, a, { ...query, cursor: first.nextCursor! }), 'INVALID_CURSOR', 'cursor_filtros_no_reutilizable');
  }
  await rejected(port.products(ca, b, { status: 'active', q: 'PAGE-', cursor: first.nextCursor! }), 'INVALID_CURSOR', 'cursor_no_cruza_empresa');
  await rejected(port.products(seller, a, { status: 'active', q: 'PAGE-', cursor: first.nextCursor! }), 'INVALID_CURSOR', 'cursor_no_cruza_usuario');
  await rejected(port.categories(ca, a, first.nextCursor!), 'INVALID_CURSOR', 'cursor_no_cruza_coleccion');
  await admin.query("UPDATE app_private.membership SET role='SELLER' WHERE user_id=$1 AND company_id=$2", [ca.userId, a]);
  await rejected(port.products(ca, a, { status: 'active', q: 'PAGE-', cursor: first.nextCursor! }), 'INVALID_CURSOR', 'cursor_revalida_rol_vigente');
  await admin.query("UPDATE app_private.membership SET role='COMPANY_ADMIN' WHERE user_id=$1 AND company_id=$2", [ca.userId, a]);
  await admin.query("UPDATE app_private.company SET status='SUSPENDED' WHERE id=$1", [a]);
  await rejected(port.products(ca, a, { status: 'active', cursor: 'invalid' }), 'COMPANY_SUSPENDED', 'autoriza_antes_de_decodificar_cursor');
  check((await port.product(ca, b, pb.id)).id === pb.id, 'suspension_no_bloquea_otra_empresa');
  await admin.query("UPDATE app_private.company SET status='ACTIVE' WHERE id=$1", [a]);
  await admin.query('DELETE FROM app_private.membership WHERE user_id=$1 AND company_id=$2', [ca.userId, a]);
  await rejected(port.products(ca, a, { status: 'active', cursor: first.nextCursor! }), 'RESOURCE_NOT_FOUND', 'cursor_no_supera_pertenencia_revocada');
  await membership(ca, a, 'COMPANY_ADMIN');

  step = 'rls';
  for (const table of ['category', 'product']) {
    await rejected(tenantPool.query(`SELECT * FROM app_private.${table}`), '42501', 'runtime_sin_select_directo');
    const rls = await admin.query('SELECT relrowsecurity AND relforcerowsecurity AS safe FROM pg_class WHERE oid=$1::regclass', [`app_private.${table}`]);
    check(rls.rows[0].safe, 'rls_forzado');
  }
  const owner = await admin.connect();
  try {
    await owner.query('BEGIN'); await owner.query('SET LOCAL ROLE wc_tenant_owner');
    check((await owner.query('SELECT * FROM app_private.product')).rows.length === 0, 'owner_sin_contexto_default_deny');
    await owner.query(`SELECT set_config('wc.user_id',$1,true),set_config('wc.session_id',$2,true),set_config('wc.company_id',$3,true),
      set_config('wc.operation','catalog_product_patch',true),set_config('wc.tx_marker',txid_current()::text,true)`, [ca.userId, ca.sessionId, a]);
    check((await owner.query('SELECT * FROM app_private.product WHERE company_id=$1', [b])).rows.length === 0, 'owner_contexto_no_lee_otra_empresa');
    check((await owner.query("UPDATE app_private.product SET name='No' WHERE company_id=$1 RETURNING id", [b])).rows.length === 0, 'rls_no_modifica_otra_empresa');
    await owner.query("SELECT set_config('wc.user_id','invalid',true)");
    check((await owner.query('SELECT * FROM app_private.product')).rows.length === 0, 'contexto_malformado_deniega');
    await owner.query("SELECT set_config('wc.user_id',$1,true),set_config('wc.tx_marker','stale',true)", [ca.userId]);
    check((await owner.query('SELECT * FROM app_private.product')).rows.length === 0, 'marcador_transaccion_obsoleto_deniega');
  } finally { await owner.query('ROLLBACK'); owner.release(); }
  const accidental = await admin.connect();
  try {
    step = 'accidental_privileges';
    await accidental.query('BEGIN');
    await accidental.query('GRANT USAGE ON SCHEMA app_private TO wc_tenant');
    await accidental.query('GRANT SELECT ON app_private.product,app_private.category TO wc_tenant');
    await accidental.query('CREATE POLICY accidental_catalog_test ON app_private.product FOR SELECT TO wc_tenant USING(true)');
    await accidental.query('CREATE POLICY accidental_catalog_test ON app_private.category FOR SELECT TO wc_tenant USING(true)');
    await accidental.query('SET LOCAL ROLE wc_tenant');
    check((await accidental.query('SELECT * FROM app_private.product')).rows.length === 0, 'deny_runtime_resiste_grant_y_politica_permisiva_producto');
    check((await accidental.query('SELECT * FROM app_private.category')).rows.length === 0, 'deny_runtime_resiste_grant_y_politica_permisiva_categoria');
    await accidental.query('SET LOCAL ROLE wc_data_owner');
    check((await accidental.query('SELECT * FROM app_private.product')).rows.length === 0, 'force_rls_somete_owner_tabla');
  } finally { await accidental.query('ROLLBACK'); accidental.release(); }
  await rejected(admin.query('INSERT INTO app_private.product(id,company_id,name,code,category_id,price) VALUES($1,$2,$3,$4,$5,1.00)',
    [randomUUID(), a, 'Synthetic', 'CROSS-FK', catB.id]), '23503', 'fk_compuesta_impide_relacion_cruzada_aun_admin');
  await rejected(admin.query('UPDATE app_private.product SET price=-1 WHERE id=$1', [p.id]), '23514', 'check_precio_no_negativo');
  await rejected(admin.query('UPDATE app_private.product SET company_id=$1 WHERE id=$2', [b, p.id]), '23514', 'trigger_empresa_inmutable');
  const helpers = await admin.query(`SELECT bool_and(NOT has_function_privilege('wc_tenant',p.oid,'EXECUTE')
    AND NOT has_function_privilege('wc_platform',p.oid,'EXECUTE')) AS safe FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='app_api' AND p.proname LIKE '\\_catalog\\_%' ESCAPE '\\'`);
  check(helpers.rows[0].safe, 'helpers_no_ejecutables_runtime');
  check((await admin.query("SELECT NOT has_function_privilege('wc_platform','app_api.catalog_product(uuid,uuid,uuid,uuid,text,jsonb)','EXECUTE') AS safe")).rows[0].safe, 'plataforma_sql_sin_gateway_comercial');
  check((await client.$queryRaw<Array<{ clean: boolean }>>`SELECT coalesce(current_setting('wc.company_id',true),'')='' AND coalesce(current_setting('wc.tx_marker',true),'')='' AS clean`)[0]?.clean, 'contexto_no_persiste_en_pool');
  const dirtyPool = new Pool({ ...options, user: 'wc_tenant', password: runtimePassword, max: 1 }); pools.push(dirtyPool);
  const dirty = runtime(dirtyPool);
  await dirty.$queryRaw`SELECT set_config('wc.company_id',${a},false)`;
  await rejected(new PrismaCatalogPort(dirty, randomBytes(32)).products(ca, a, { status: 'active' }), 'SERVICE_TEMPORARILY_UNAVAILABLE', 'pool_contaminado_falla_cerrado');

  step = 'http_integrated';
  await admin.query(`ALTER ROLE wc_identity LOGIN PASSWORD '${runtimePassword}'`);
  const identityPool = new Pool({ ...options, user: 'wc_identity', password: runtimePassword, max: 2 }); pools.push(identityPool);
  const { Test } = await import('@nestjs/testing');
  const compiled = <T>(file: string): Promise<T> => import(new URL(`../dist/${file}`, import.meta.url).href) as Promise<T>;
  const { CatalogModule } = await compiled<typeof import('../src/modules/catalog/catalog.module.js')>('modules/catalog/catalog.module.js');
  const { CatalogRuntime } = await compiled<typeof import('../src/modules/catalog/runtime.js')>('modules/catalog/runtime.js');
  const { AuthRuntime } = await compiled<typeof import('../src/modules/auth/runtime.js')>('modules/auth/runtime.js');
  const { authJsonMiddleware } = await compiled<typeof import('../src/modules/auth/strict-json.js')>('modules/auth/strict-json.js');
  const { AccessTokens } = await compiled<typeof import('../src/modules/auth/crypto.js')>('modules/auth/crypto.js');
  const { AuthService } = await compiled<typeof import('../src/modules/auth/auth.service.js')>('modules/auth/auth.service.js');
  const { PrismaIdentityPort } = await compiled<typeof import('../src/modules/auth/persistence/adapters.js')>('modules/auth/persistence/adapters.js');
  const { CompanyCursor } = await compiled<typeof import('../src/modules/auth/cursor.js')>('modules/auth/cursor.js');
  const { PrismaCatalogPort: HttpCatalogPort } = await compiled<typeof import('../src/modules/catalog/persistence.js')>('modules/catalog/persistence.js');
  const jwt = new AccessTokens(randomBytes(32));
  const identityPort = new PrismaIdentityPort(runtime(identityPool), new CompanyCursor(randomBytes(32)));
  const notLogin = async () => { throw new Error('LOGIN_NOT_PART_OF_THIS_TEST'); };
  const service = new AuthService(identityPort, { consume: notLogin, checkLoginFailures: notLogin }, jwt, '$argon2id$v=19$synthetic-only');
  const httpPort = new HttpCatalogPort(client, randomBytes(32));
  const module = await Test.createTestingModule({ imports: [CatalogModule] })
    .overrideProvider(AuthRuntime).useValue({ ready: async () => ({ service }) })
    .overrideProvider(CatalogRuntime).useValue({ ready: async () => httpPort }).compile();
  const app = module.createNestApplication();
  try {
    app.setGlobalPrefix('api'); app.use(authJsonMiddleware(true)); await app.listen(0, '127.0.0.1');
    const base = await app.getUrl();
    const http = async (route: string, principal: Principal | undefined = ca, method = 'GET', body?: unknown, raw?: string) => {
      const headers: Record<string, string> = {};
      if (principal) headers.Authorization = `Bearer ${await jwt.issue(principal)}`;
      if (body !== undefined || raw !== undefined) headers['Content-Type'] = 'application/json';
      const response = await fetch(`${base}/api/companies/${a}${route}`, { method, headers,
        body: raw ?? (body === undefined ? undefined : JSON.stringify(body)), signal: AbortSignal.timeout(15000) });
      const json = await response.json() as { id?: string; name?: string; isActive?: boolean; price?: string; items?: unknown[]; error?: { code: string } };
      return { response, json };
    };
    const listed = await http('/products', seller);
    check(listed.response.status === 200 && listed.json.items?.length === 20, 'http_lista_real20');
    check(listed.response.headers.get('cache-control') === 'no-store', 'http_privado_no_store');
    check((await http(`/products/${p.id}`, seller)).json.price === '0.01', 'http_detalle_precio_texto');
    const created = await http('/products', ca, 'POST', { ...input, code: 'HTTP', price: '0.10' });
    check(created.response.status === 201 && created.json.price === '0.10' && !!created.json.id, 'http_alta201');
    check((await http(`/products/${created.json.id}`, ca, 'PATCH', { name: 'HTTP cambiado' })).json.name === 'HTTP cambiado', 'http_patch200');
    const deactivated = await http(`/products/${created.json.id}/deactivate`, ca, 'POST');
    check(deactivated.response.status === 200 && deactivated.json.isActive === false, 'http_desactivar200');
    check((await http('/categories', seller)).response.status === 200, 'http_categorias200');
    const categoryCreated = await http('/categories', ca, 'POST', { name: 'HTTP categoría' });
    check(categoryCreated.response.status === 201 && !!categoryCreated.json.id, 'http_categoria201');
    check((await http(`/categories/${categoryCreated.json.id}`, ca, 'PATCH', { name: 'HTTP editada' })).json.name === 'HTTP editada', 'http_categoria_patch200');
    // Explicit missing identity, because the helper defaults principal to ca.
    const noAuth = await fetch(`${base}/api/companies/${a}/products`, { signal: AbortSignal.timeout(15000) });
    check(noAuth.status === 401, 'http_sin_jwt401');
    check((await http('/products', outsider)).response.status === 404, 'http_ajeno404');
    check((await http('/products', seller, 'POST', input)).response.status === 403, 'http_vendedor_escritura403');
    check((await http('/products', ca, 'POST', { ...input, code: 'HTTP' })).response.status === 409, 'http_codigo_inactivo_sigue_reservado409');
    check((await http('/products?limit=999')).response.status === 400, 'http_no_evade_paginacion');
    check((await http('/products', ca, 'POST', { ...input, price: 0.1 })).response.status === 400, 'http_precio_number_rechazado');
    check((await http('/products', ca, 'POST', undefined, '{"name":"a","name":"b"}')).response.status === 400, 'http_json_duplicado_rechazado');
    check((await http('/PrOdUcTs', ca, 'POST', undefined, '{"name":"a","name":"b"}')).response.status === 400, 'http_guarda_coincide_mayusculas_express');
    const { default: request } = await import('supertest');
    const getWithBody = await request(app.getHttpServer()).get(`/api/companies/${a}/products/${p.id}`)
      .set('Authorization', `Bearer ${await jwt.issue(ca)}`).send({});
    check(getWithBody.status === 400, 'http_get_body_rechazado');
    check((await http(`/products/${p.id}/deactivate`, ca, 'POST', {})).response.status === 400, 'http_desactivar_body_rechazado');
    check((await http(`/products/${p.id}`, ca, 'PATCH', undefined, '{"description":"' + 'x'.repeat(17000) + '"}')).response.status === 413, 'http_limite16KiB');
    check((await http(`/products/${p.id}`, ca, 'PATCH', { isActive: true })).response.status === 400, 'http_no_reactivar_por_patch');
    const removed = await fetch(`${base}/api/companies/${a}/products/${p.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${await jwt.issue(ca)}` } });
    check(removed.status === 404, 'http_no_borrado');
  } finally { await app.close(); }

  step = 'concurrent_suspension';
  const holder = await tenantPool.connect();
  try {
    await holder.query('BEGIN');
    await holder.query(`SELECT set_config('wc.user_id',$1,true),set_config('wc.session_id',$2,true),set_config('wc.company_id',$3,true),
      set_config('wc.operation','catalog_product_read',true),set_config('wc.tx_marker',txid_current()::text,true)`, [ca.userId, ca.sessionId, a]);
    check((await holder.query("SELECT app_api.catalog_product($1,$2,$3,$4,'read',NULL) AS result", [ca.userId, ca.sessionId, a, p.id])).rows[0].result.code === 'OK', 'operacion_en_curso_toma_locks');
    let settled = false;
    const suspension = admin.query("UPDATE app_private.company SET status='SUSPENDED' WHERE id=$1", [a])
      .then(() => { settled = true; return null; }, (error: unknown) => { settled = true; return error; });
    await setTimeout(150); check(!settled, 'suspension_espera_operacion_autorizada');
    await holder.query('COMMIT'); const failure = await suspension; if (failure) throw failure;
  } finally { await holder.query('ROLLBACK'); holder.release(); }
  await rejected(port.product(ca, a, p.id), 'COMPANY_SUSPENDED', 'suspension_confirmada_bloquea_siguiente_operacion');
  await admin.query("UPDATE app_private.company SET status='ACTIVE' WHERE id=$1", [a]);

  step = 'index_explain';
  await admin.query(`INSERT INTO app_private.product(id,company_id,name,code,category_id,price)
    SELECT gen_random_uuid(),$1,'Synthetic','PLAN-'||g,$2,0.10 FROM generate_series(1,3000) g`, [b, catB.id]);
  await admin.query('ANALYZE app_private.product');
  const plan = await admin.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT id FROM app_private.product WHERE company_id=$1 AND category_id=$2 AND is_active=true ORDER BY created_at,id LIMIT 20', [a, cat.id]);
  const indexesUsed = (value: unknown): string[] => {
    if (Array.isArray(value)) return value.flatMap(indexesUsed);
    if (!value || typeof value !== 'object') return [];
    const row = value as Record<string, unknown>;
    return [...(typeof row['Index Name'] === 'string' ? [row['Index Name']] : []), ...Object.values(row).flatMap(indexesUsed)];
  };
  const used = indexesUsed(plan.rows[0]['QUERY PLAN']);
  check(used.includes('product_company_id_category_id_is_active_created_at_id_idx'), 'plan_filtro_categoria_activos_usa_indice');
  console.log(`CATALOG_EXPLAIN_OK ${used.join(',')}; consulta sintética de datos, no benchmark del gateway ni SLA.`);
  checkHistoricalSql();
  console.log(`CATALOG_POSTGRES_OK ${count} comprobaciones, PostgreSQL17/Prisma reales. Sin DEV, perfiles ni SQL007.`);
} catch (error) {
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && /^[A-Z0-9]{5}$/.test(error.code) ? error.code : 'sanitized';
  console.error(`CATALOG_POSTGRES_FAILED step=${step} code=${code} (sin SQL, credenciales ni datos privados)`); process.exitCode = 1;
} finally {
  await Promise.allSettled(clients.map(c => c.$disconnect()));
  await Promise.allSettled(pools.map(p => p.end()));
  if (started) execFileSync('docker', ['stop', name], { stdio: 'ignore', timeout: 30000 });
}
