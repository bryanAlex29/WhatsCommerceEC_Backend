# Catálogo — backend RF-07 habilitado en DEV

**Actualización operativa:** SQL009/010 y catálogoDEV fueron habilitados tras aprobación explícita, respaldo restaurado yensayo enclon. Arranque actual`catalog-api-local.ts`; [evidencia y comandos](catalog-dev-readiness.md#aplicación-autorizada-y-verificada--1-de-diciembre-de2026). Las indicaciones siguientes de «sin aplicar» corresponden a la preparación inicial. La appmóvil se implementó después en su repositorio; su aceptación física sigue pendiente. No se añaden datos ficticios ni se activan empresas pendientes.

Fuente funcional: `../../docs/DERCAS.md`§21. Contrato técnico inicial: `../../docs/CONTRATO-DETALLADO-PROPUESTA.md`§8. Backend implementado y ensayado en aislamiento; no habilitado en DEV ni entregado en móvil.

## Implementado en este incremento

- Tipos y puerto para productos/categorías, sin inventario ficticio.
- Validadores de alta/edición, precio USD textual exacto, identificadores, búsqueda/filtros y continuación.
- Ámbito de cursor que reutiliza AES-GCM y liga empresa, rol vigente, colección y filtros, además de identidad/sesión y vencimiento del codec existente.
- Modelo Prisma ampliado con `Category`/`Product`, manteniendo un `baseline.prisma` reproducible del histórico de diez modelos. `prisma:sql:check` verifica baseline→SQL001 y baseline→modelo vigente contra SQL009; `check:persistence` incluye el incremento y los SHA256 de000–008. Ningún comando conecta/aplica DDL.
- `009_catalog_schema.sql`: dos tablas, índices empresariales, unicidad de código y FK compuesta empresa/categoría. `010_catalog_access.sql`: restricciones, triggers, FORCE RLS, políticas por contexto, funciones con autorización vigente y grantsEXECUTE-only. No habilitaLOGIN ni crea cuentas.
- `PrismaCatalogPort`: contexto transaccional, consultas parametrizadas y reautorización **antes** de interpretar cursores. Locks Company→Session→Membership para coordinar suspensión/revocación/roles; vendedor no escribe y plataforma no obtiene privilegios comerciales implícitos.
- Ocho rutas REST de productos/categorías del contrato§8: listado/detalle/alta/edición/desactivación y listado/alta/edición de categorías. Middleware JSONestricto16KiB, sin claves duplicadas ni cuerpo enGET/desactivación, también para mayúsculas que Express admite.
- `CatalogRuntime` lazy requiere `CATALOG_ENABLED=true` yAUTH previamente válido; utiliza solo `AUTH_TENANT_DATABASE_URL`/`wc_tenant`. No conecta al arranque ni migra. Plantilla permanecefalse; no se modificaron perfiles privados.

## No implementado todavía

- Pantallas móviles de catálogo/detalle, formularios y acceso desde Inicio.
- Movimientos/existencias y su historial (siguiente incremento funcional).
- Aplicador operativo DEV con respaldo/restauración/recibo revisados y autorización separada. No habilitar el catálogo solo por cambiar una bandera.

## Obligaciones al integrar

1. Preservar SQL000–008 byte por byte y `baseline.prisma` como snapshot histórico; no añadir futuros modelos allí. El generador deSQL001 ahora solo reproduce ese baseline y rechaza sobrescribir un archivo existente diferente incluso con`--write`. Nuevos incrementos deben tener su propio diff verificable.
2. Reautorizar identidad, sesión, pertenencia, rol y estado empresarial en cada transacción. Admin empresarial escribe, vendedor consulta; plataforma no obtiene acceso comercial sin pertenencia independiente. `CatalogPort` no lo implementa por sí solo.
3. Usar roles restringidos/FORCE RLS y consultas parametrizadas. La relación producto/categoría debe estar protegida por empresa también en PostgreSQL, y el código debe ser único por empresa aun bajo concurrencia.
4. Autorizar antes de interpretar el cursor; jamás tomar rol/contexto del cliente. Paginar y filtrar en SQL hasta20, orden `createdAt,id`. Escapar `%`/`_` si se usa `LIKE` para búsqueda literal.
5. Probar API y roles PostgreSQL efectivos con empresas sintéticas A/B, sesiones revocadas, suspensión, categorías ajenas, códigos concurrentes y conexiones reutilizadas. Verificar el contrato en cliente y descartar respuestas tardías.
6. No aplicar DDL a DEV ni cambiar datos/credenciales/activaciones por esta implementación. La rama contiene además el WIP anterior de retiro de invitaciones: no incluirlo o descartarlo inadvertidamente al preparar commits/publicación.

## Verificación ejecutada

- `npm run test:catalog:postgres`: **116 comprobaciones** con PostgreSQL17, Prisma, JWT, Nest yHTTP reales en un contenedor nuevo con puerto loopback efímero, contraseñas aleatorias solo de prueba, sin perfiles ni volúmenesDEV. Incluye inventario de preflight antes/después deDDL. Se aplicaron000–006/008/009/010 únicamente allí;007 sigue excluido. El contenedor propio se elimina al terminar.
- Cobertura: administrador/vendedor/plataforma con y sin pertenencia, empresasA/B, sesión revocada/vencida, categorías/productos ajenos, FK cruzada, unicidad concurrente, código exacto, dinero sin coerción/redondeo, PATCH/descripción, desactivación idempotente, búsqueda literal, paginación20/desempate y filtros, cursor ligado a rol vigente, suspensión, pertenencia retirada, rolowner sometido aRLS, runtime sinSELECT directo niEXECUTE dehelpers y pool contaminado que falla cerrado.
- Las ocho rutas se ensayaron con JWT firmado y sesión revalidada en PostgreSQL, más rechazo de escritura de vendedor/401/404/409/bodyprohibido/JSONduplicado/16KiB. No es un test de login ni de cuotasRedis: el harness emiteJWT efímeros para sesiones sintéticas existentes y no ejecutaSMTP.
- Suspensión concurrente espera una lectura autorizada en curso y bloquea la siguiente trascommit. `EXPLAIN(ANALYZE,BUFFERS)` de consulta sintética por empresa/categoría/activos usó `product_company_id_category_id_is_active_created_at_id_idx`. No es un benchmark del gateway bajo RLS ni prueba deSLA.
- Las unitarias del puerto usan Prisma simulado y no se presentan como evidenciaRLS. Tipos/lint/build, Prisma validate/generate y comparación offline se verifican por separado. No se realizaron pruebas móviles de este incremento.
- Comprobación negativa adicional: aun concediendo temporalmente USAGE/SELECT y una política permisiva al runtime, la política restrictiva devuelve cero filas. Se probó en transacción aislada que se revierte; esos grants/políticas no forman parte delSQL entregado. FORCE RLS también somete al propietario de las tablas, y un marcador transaccional obsoleto deniega acceso.

### Regresión ejecutada en este incremento

| Comando | Resultado |
| --- | --- |
| `npm run typecheck`, `npm run lint`, `npm run build` | Correctos |
| `npm test` | 435 unitarias,28 suites correctas (incluye preparación preflight) |
| `npm run test:e2e` | 59 HTTP existentes,6 suites correctas (no sustituye el runner integrado de catálogo) |
| `npm run prisma:validate`, `npm run prisma:generate`, `npm run prisma:sql:check`, `npm run check:persistence` | Correctos, sin conexión ni ejecuciónSQL |
| `npm run test:persistence` | 36 pruebas offline correctas, incluidas en las435 anteriores |
| `npm run test:catalog:postgres` | 116 comprobaciones integradas correctas |
| `node --import tsx test/companies-postgres.ts` | 75 comprobaciones Prisma/PG17 de Empresas correctas |
| `npm run test:recovery:postgres` | 67 comprobaciones PG17 de recuperación correctas |
| `git diff --check`; comparación deSQL000–008 conHEAD | Sin problemas/sin diferencias |

Los tres runnersPostgreSQL usan contenedores propios desechables; no se aplicóDDL alDEV existente. La rama conserva WIP previo sincommit/publicación. El incremento no incluye dependencias nuevas ni una actualización deauditoría de paquetes.

Preparación posterior: [preflight y secuencia operativa pendiente](catalog-dev-readiness.md). La inspección deDEVsololectura pasó, sin habilitar rutas ni escribir datos/perfiles; el launcheractivo no incorporaCatálogo automáticamente. Backup/ensayo y aplicación requieren aprobación aparte.

## Key Learnings:

1. El baseline reproduceSQL001 sin regenerarlo; el diff adicional y los hashes mantienen control del modelo vigente y del historial por separado.
2. Dinero textual canónico evita redondeo/coerción de JS, pero no sustituye restricciones monetarias en PostgreSQL.
3. Un cursor criptográficamente válido no autoriza una operación: su ámbito debe provenir de permisos vigentes verificados en la transacción.
