# Entrega 1.4a — SQL revisable, no aplicado

**Retiro de invitaciones:** las tablas/modelos heredados y SQL000–008 se conservan para preservar datos y recibos. `007_initial_invitations.sql` queda como historial; no se ejecuta ni se reaplica para este retiro. No hay módulo/worker de invitaciones ni un flujo de alta sustituto. No borrar datos ni limpiar colas o tablas por inferencia. Ver [decisión y alcance](../../docs/invitations-retired.md).

**Aplicación posterior autorizada:** el conjunto 000–004 se aplicó exclusivamente al
cluster DEV aislado `whatscommerceec-auth-dev`, con recibo SHA-256 administrativo y
pruebas reales de sus funciones/ACL/contexto. Los encabezados «no aplicado» de los
artefactos conservan el estado de su preparación original; no se modifican archivos
SQL ya registrados para cambiar ese texto. Ver [operación local](../../scripts/auth-local.md)
y [aceptación real](../../test/auth-real.md). Nada de ello autoriza aplicación productiva.

**Continuación Subfase 1.4:** `004_auth_context.sql` prepara funciones y propietarios internos
especializados para identidad/contexto empresarial, después de los archivos 000–003. Sigue
sin aplicar y requiere revisión/ejecución autorizadas. Ver
[`src/modules/auth/persistence/README.md`](../../src/modules/auth/persistence/README.md).
Los controles `check:persistence` de esta entrega base siguen limitados a los cuatro archivos
originales; las pruebas textuales específicas de SQL004 tampoco demuestran su sintaxis,
permisos efectivos ni RLS real. No habilitar roles LOGIN por la existencia de estos archivos.

Alcance parcial de RF-01/RF-02 y seguridad/integridad, conforme a DERCAS §16.10–16.13 del workspace. No acepta todavía los casos de uso empresariales ni demuestra aislamiento real.

## Archivos y orden de revisión

| Archivo | Contenido preparado |
| --- | --- |
| `000_roles.sql` | Cinco roles NOLOGIN sin privilegios elevados ni membresías; esquemas `app_private`/`app_api` y defaults restringidos. |
| `001_schema.sql` | DDL generado desde vacío con los diez modelos Prisma, enums, índices y FK Restrict. |
| `002_constraints.sql` | CHECK, triggers de integridad/timestamps y FK circular de refresh diferible hasta commit. |
| `003_rls.sql` | Ownership, revocaciones, ENABLE/FORCE RLS y políticas restrictivas de denegación para los cuatro runtimes. |

**No ejecutar estos archivos sin autorización posterior explícita**, tampoco como prueba con rollback. No son migraciones instaladas ni scripts idempotentes; no adoptan roles/políticas existentes. Su futura aplicación requiere revisar el estado de la base y un procedimiento que se detenga ante errores. Cada archivo tiene su transacción: el conjunto no es atómico entre archivos. No usarlo contra una base compartida/productiva ni exponer runtime mientras la preparación esté incompleta.

El aplicador futuro debe poder crear los roles/esquemas y asumir `wc_data_owner`, sin conceder ese rol al runtime. `001` y `002` crean objetos bajo ese owner para aplicar sus default privileges desde el origen; cambiar ownership después no aplica defaults retroactivamente. Las funciones trigger son SECURITY INVOKER, con `search_path` fijo y EXECUTE público revocado. No son funciones de negocio.

## Comprobaciones sin PostgreSQL

Desde el checkout backend, con las dependencias existentes:

```text
npm run prisma:validate
npm run prisma:generate
npm run prisma:sql:check
npm run check:persistence
npm run test:persistence
```

- `prisma:sql` reproduce `001_schema.sql` desde `baseline.prisma` histórico, no desde el modelo vigente ampliado. No conecta ni aplica SQL. Prisma carga su configuración habitual, que puede cargar `.env`, sin imprimir sus valores.
- SQL001 publicado es inmutable: un archivo existente diferente no se reemplaza ni con`--write`. `prisma:sql:check` compara el baseline y luego los SHA256 de000–008 más el diffincremental009 entrebaseline ymodelo vigente; falla ante drift.
- `check:persistence` revisa los cuatroSQL de base contra los diezmodelos delbaseline y verifica también el historial/incremento009. Sin conexión ni ejecuciónSQL. **No es un parser PostgreSQL ni una auditoría exhaustiva de seguridad.**
- `test:persistence` prueba ese inspector y el renderizador con fixtures, y revisa los archivos reales. No prueba sintaxis SQL, permisos efectivos, triggers, integridad real, RLS ni concurrencia.

## Límites de esta entrega

- Los cuatro runtimes permanecen NOLOGIN y sin acceso directo a tablas. USAGE en `app_api` no concede funciones ni acceso privado. Aún no existen funciones/proyecciones operativas ni propietarios internos especializados para ellas.
- Las políticas restrictivas `false` apuntan a los runtimes, no a PUBLIC. Los futuros propietarios especializados necesitan permisos/políticas explícitos y no deben heredar esos runtimes. FORCE RLS no limita superusuarios ni la capacidad DDL del propietario.
- UUIDv4 se genera en Prisma/servidor, no mediante un default SQL; una futura inserción SQL debe proporcionarlo. `timestamptz` representa instantes; configurar salida UTC en la integración futura.
- Los CHECK de correo y prefijo PHC son guardas parciales, no validación completa IDNA/Unicode ni prueba de Argon2id. Las validaciones y parámetros aprobados requieren implementación backend.
- La FK `(Session.id, currentRefreshGeneration)` apunta al historial de su propia sesión y se difiere en `002`; la sesión y su primera generación deberán crearse juntas. Prisma no conserva esa diferibilidad por sí solo.
- Outbox y emisiones conservan generaciones históricas sin FK hacia la generación mutable de Invitation. Las emisiones sí relacionan invitación y empresa mediante FK compuesta. La nulabilidad del ciphertext permite únicamente los estados terminales previstos para limpieza; no hay worker ni limpieza ejecutándose.
- Faltan funciones autorizadas, verificación vigente de sesión/pertenencia/estado, contexto A dentro de transacciones Prisma, locks y operaciones atómicas, credenciales LOGIN autorizadas, endpoints y entrega de correo. No hay login, aceptación de invitaciones ni refresh funcional.
- Antes de afirmar seguridad real se necesita una etapa autorizada de ejecución PostgreSQL 17 y pruebas con roles efectivos: denegación sin contexto, empresa A/B, proyección de vendedor, restricciones/triggers, refresh y carreras. No se ejecutó SQL en esta entrega.

No ejecutar `prisma db push`, `migrate dev`, `migrate deploy` ni `db execute` por inferencia. Los cuatro archivos y su revisión completa deben preservarse: el esquema Prisma por sí solo no reproduce todas las garantías SQL.

## Evidencia de revisión — 6 de noviembre de 2026

Pasaron Prisma validate/generate, comparación offline del DDL, inspector estático, typecheck, lint y build. Jest: **82/82 unitarias** (incluidas **25/25 de artefactos**, también ejecutadas por separado) y **11/11 e2e HTTP**. Estas últimas preservan el bootstrap, no prueban rutas empresariales. `.env`, el cliente generado y `dist/` siguen ignorados por Git. No se instalaron dependencias ni se ejecutó SQL, migración, aprovisionamiento, commit, push o PR. Sintaxis SQL y seguridad efectiva PostgreSQL pendientes de verificación autorizada.
# Incremento de recuperación

`005_password_recovery.sql` es posterior e independiente de la base000–004. No modificar los archivos previos ya aplicados ni regenerar001. Véase [operación y pruebas de recuperación](../../docs/password-recovery.md). Activar recuperación requiere005 antes de iniciar la API con `RECOVERY_ENABLED=true`. Su aplicación y configuración privada no se ejecutan automáticamente al iniciar la API.

# Incremento Empresas (bloque 1)

`006_companies.sql` requiere 000–005, conserva sus bytes y agrega solo las funciones/políticas de administración empresarial y consulta autorizada de sucursales. No incluye invitaciones ni aprovisiona LOGIN/password por sí solo. Probado en PostgreSQL17 desechable y posteriormente aplicado en DEV local con autorización, respaldo cifrado/restauración comprobada y recibo `wc_ops.companies_receipt`. El script operativo aprovisionó `wc_platform` restringido y un overlay privado separado. Véase [guía de Empresas](../../docs/companies.md). Otra aplicación requiere autorización específica; no ejecutar el conjunto anterior otra vez.

## Incremento Catálogo — SQL009/010, no aplicado a DEV

**Aplicación posterior autorizada:** el1dediciembre2026elpropietario aprobó «ok aplica». Se aplicaron únicamente009/010 enDEV con transacción+`wc_ops.catalog_receipt`, respaldo cifrado restaurado yensayo previo; datos anteriores, roles/credenciales/perfiles preservados. Catálogo activo mediante`catalog-api-local.ts`; los bullets depreparación siguientes conservan su estadohistórico. [Evidencia operativa](../../docs/catalog-dev-readiness.md). No volver aaplicar ni asumir autorización productiva.

- `009_catalog_schema.sql`: diff verificable `baseline.prisma`→`schema.prisma`; dos tablas e índices/FK deRF07. El baseline sigue reproduciendoSQL001 byte porbyte. El manifiesto `prisma/historical-sql-sha256.json` fija000–008, incluido007solo comohistórico, nunca como requisito de ejecución delcatálogo.
- `010_catalog_access.sql`: collationC para códigoexacto, CHECK/triggers/FORCERLS, políticas por contexto y gateways autorizados como `wc_tenant_owner`NOLOGIN; runtime`wc_tenant`EXECUTE-only. NingúnDELETE, registro deusuario, activación ni privilegio comercial global deplataforma.
- Orden ensayado en contenedor nuevo:000–006,008,009,010. No ejecutar007. AmbosSQLnuevos deben revisarse como conjunto; no exponer runtime entre ellos. Los modelos Prisma no sustituyenRLS, CHECK/triggers/ACL de010 ni los SQLcomplementarios históricos.
- `npm run test:catalog:postgres` crea únicamente su propio contenedor efímero y ensayaPrisma/JWT/Nest/HTTP/PG17 con datos sintéticos; no leeperfilesDEV. Evidencia y límites en[catálogo](../../docs/catalog.md).
- `CATALOG_ENABLED=false` por defecto. HabilitarDEV requiere autorización, respaldo/restauración comprobados y procedimiento/recibo operativo separado; no existe un aplicadorDEV de catálogo en este incremento. No volver a ejecutar000–008 en una baseexistente.

## Incremento de acceso inicial — SQL011/012/013, no aplicado a DEV

Decisión posterior DERCAS§22: contraseña temporal por correo, cambio obligatorio y activación inicial atómica. Sustituye el pendiente de alta, sin reintroducir invitaciones ni SQL007.

- `011_initial_access.sql`: dos tablas nuevas, exclusividad de pertenencia por usuario, reserva de correo protegida ante inserciones/ediciones concurrentes de identidad, permisos internos y FORCE RLS. Los multivínculos históricos bloquean la aplicación sin borrar ni reasignar datos.
- `012_initial_access_functions.sql`: gateways de preparación, consulta mínima de credencial, consumo y cambio final. Plataforma e identidad tienen funciones distintas, sin acceso a tablas. No modifica LOGIN/password de roles PostgreSQL ni sobrescribe contraseñas de usuarios existentes.
- `013_initial_access_delivery.sql`: consulta autorizada de destinatario y gateways de entrega con leases, reintentos y limpieza de payload. Solo `wc_delivery` puede reclamar/finalizar correo; no recibe acceso a tablas ni hashes de contraseña.
- `npm run test:initial-access:postgres`: 86 comprobaciones PG17/Prisma/Argon2/Nest/HTTP reales correctas en un contenedor nuevo. No lee perfiles DEV ni envía correo. La sección HTTP instrumenta cuotas en vez de usar Redis; no prueba el worker BullMQ en ejecución.
- Requiere000–006,008–010 en base nueva. No exponer runtime entre011/012/013. No aplicar a DEV por la existencia de estos archivos; faltan clientes y preparación operativa con respaldo/ensayo/recibo atómico y configuración privada.
- Las verificaciones offline actuales del modelo Prisma y catálogo no cubren011/012/013; su prueba específica ejecuta estos SQL con PostgreSQL real. Integrar también su representación/verificación incremental antes de habilitarlo. Ver [estado y pendientes](../../docs/initial-access.md).
