# Preparación de catálogo DEV — no autorización de aplicación

**Actualización posterior vigente:** el propietario autorizó «ok aplica» después del respaldo/ensayo. SQL009/010 fueron aplicados y el catálogo fue habilitado enDEV el1dediciembre2026; ver la sección «Aplicación autorizada y verificada» al final. Los pasos pendientes siguientes conservan el registro de preparación anterior, no el estado operativo actual.

## Estado comprobado

`npm run catalog:preflight:local -- --check ..\WhatsCommerceEC_Backend` pasó contra el DEV local conocido. Solo lectura impuesta por PostgreSQL mediante `default_transaction_read_only=on` y transacción de lectura repetible; no aplica SQL, hace backups, modifica perfiles, crea cuentas ni inicia/reinicia procesos.

Comprueba previamente los artefactos públicos del catálogo y hashes deSQL000–008, el checkout oficial que contiene los perfiles ignorados, el contextoDocker local/contenedores conocidos, identidad de la base/administrador, recibos000–006/008, roles runtime restringidos y ausencia deSQL007 operativo. Consulta únicamente metadatos para detectar tablas, funciones, políticas o recibos de catálogo. Si encuentra cualquier objeto existente —incluida una instalación parcial— bloquea la preparación: **no adopta ni intenta reparar/reaplicar objetos**. No es un verificador exhaustivo de una instalación de catálogo ya aplicada.

El checkout de perfiles `WhatsCommerceEC_Backend` conserva los SQL000–006, pero no tieneSQL008: es anterior a esa implementación. El estadoSQL008 se verifica contra el recibo de la base y el archivo público autorizado de `WhatsCommerceEC_Backend_RecoveryPublish`; no se copia SQL, código o secretos al checkout anterior para fabricar una coincidencia.

Resultado observado: PostgreSQL/Redis saludables; recibos históricos correctos, SQL007 ausente y catálogo sin objetos. Es una observación temporal; **repetir antes de cualquier operación autorizada**. No acredita catálogo habilitado, respaldo reciente ni aceptación nativa.

## Hallazgo del arranque actual

`scripts/recovery-api-local.ts` importa explícitamente `AuthModule`, `CompaniesModule`, `HealthModule` y configuración de perfiles existentes. No usa el `AppModule` ampliado ni carga `CatalogModule`/`CATALOG_ENABLED`. Por tanto, aplicar tablas o cambiar una bandera aisladamente no habilitaría las rutas en laAPI usada por los teléfonos. No se modificó ni reinició ese launcher.

## Secuencia pendiente, sujeta a aprobación separada

1. **Respaldo y ensayo, sin mutar DEV:** reutilizar el procedimiento cifrado AES-GCM/DPAPI con ACL privada; incluir datos, roles y perfiles existentes. Restaurarlo en un contenedor nuevo sin red publicada ni volumenDEV. Verificar igualdad de filas/roles/perfiles antes del ensayo; mantener los secretos fuera deGit/logs/chat.
2. En ese clon, ensayar009+010 como un único incremento. Conservar SQL000–008; no ejecutar007. Comparar datos anteriores sin exponer contenido, comprobar restricciones/ACL/FORCERLS y que los runtime no reciben tablas/roles nuevos ni alteraciones de credenciales. La batería sintética ya pasó, pero no sustituye ensayar el respaldo del estadoDEV actual.
3. **Antes de aplicar a DEV**, presentar evidencia del respaldo/restauración/ensayo y solicitar autorización operativa explícita. Preparar un aplicador revisable con preflight repetido, lock de mantenimiento, transacción común para009+010, recibo de sus dosSHA256 y verificación posterior. No existe dicho aplicador en este incremento y no se obtiene permiso por ejecutar elpreflight.
4. Coordinar la interrupción breve deAPI para evitar escrituras durante aplicación/verificación; no detener el worker de recuperación ni cambiar red/puertos por inferencia. Preservar recuperación y los perfiles existentes. Si algo falla, detenerse: no restaurar/borrar/reintentar automáticamente elDEV.
5. Revisar un launcher específico que importeCatálogo y habilite su configuración explícitamente **solo tras verificar el recibo nuevo y permisos**; conservar el launcher anterior como referencia de reversión de código, no de datos. No copiar perfiles al checkout de publicación ni imprimir su contenido.
6. VerificarAPI primero y después probar enAndroid/iPhone con datos sintéticos autorizados: listar/crear/editar/buscar/filtrar/desactivar, permisos de vendedor, navegación/teclado/áreas seguras, suspensión, segundo plano ylogout. No activar empresas pendientes ni crear/vincular responsables para facilitar estas pruebas.

La decisión de publicar ramas/PR sigue separada de la aplicaciónDEV. Inventario/movimientos, fotos, variantes y flujo de alta/activación empresarial no se incorporan por esta preparación.

## Evidencia del preflight

- Pruebas unitarias: ausencia total, cada tipo de objeto residual bloqueado, metadatos inválidos, consultas de metadatos y CLI sololectura.
- Runner`test:catalog:postgres`: ahora116 comprobaciones integradas enPG17 efímero, incluidas ausencia antes deDDL y bloqueo después de aplicación sintética. No adopta un esquema existente.
- El modoCLI acepta solo`--check <checkout-principal>`; `--apply`/`--serve` no existen. Los fallos muestran únicamente una fase conocida, sin SQL/errores de driver/credenciales.

## Respaldo y ensayo autorizados — 1 de diciembre de2026

El propietario autorizó explícitamente crear respaldo cifrado, comprobar su restauración y ensayar009/010 **únicamente en una copia aislada, sin aplicar cambiosDEV**. Se ejecutó:

```text
npm run catalog:backup:rehearse -- --backup-rehearse-only ..\WhatsCommerceEC_Backend
```

Herramientas nuevas: `scripts/catalog-rehearsal.ts` y sus pruebas. Reutiliza `backupAndRestore` sin alterar su flujo existente; el cliente conectado aDEV tiene `default_transaction_read_only=on`. Solo el callback recibe el ejecutorpsql del contenedor restaurado con red`none`, sin puertos publicados ni volumenDEV. No hay modoapply/serve en esta herramienta.

Resultado comprobado:

- RespaldoAES-256-GCM con clave protegida porWindowsDPAPI CurrentUser yACLprivada fuera deGit. Restauración verificada de **15 tablas** y cuatro perfiles existentes; nunca se imprimieron credenciales ni se copiaron perfiles alcheckout de publicación.
- Evidencia local en `%LOCALAPPDATA%\WhatsCommerceEC\backups\2026-12-01T17-19-39-065Z-71999d95`: respaldo cifrado/clave protegida y metadatos`verified.json`/`catalog-rehearsal.json`. No incluirlos enGit ni adjuntarlos aPR. DPAPI depende de la cuentaWindows; no se acredita portabilidad a otro equipo.
- El clon aplicó **solo009+010 en una transacción común**, conRESETROLE entre secciones. Fingerprints de las15 tablas anteriores y digest de roles/credenciales antes/después: sin diferencias. No se ejecutóSQL007 ni se crearon usuarios/pertenencias/activaciones.
- Nuevas tablas vacías, owner/FORCERLS, cinco gatewaysSECURITYDEFINER consearch_path fijo, helpers no disponibles alruntime, ausencia deEXECUTEpúblico y privilegios directos a tablas, FKcompuesta, unicidad/precio y denegación sincontexto verificados.
- SHA256 ensayados:009`f51c8b187a2c6320010df2292734319594c01842242c92d894db1a5717777d1a`;010`bfd44ffb8b34d78e368011ce43066d2e893e41fa27e700ece936c700d81f63fb`. Si cambian, se requiere nuevo ensayo.
- PreflightDEV antes/después correcto; catálogo sigueausente. Perfiles fuente sin cambios. Contenedor propio retirado; PostgreSQL/RedisDEV saludables. No reinicioAPI/worker, publicación niSQLnuevo aplicado aDEV.
-438unitarias29suites y117comprobacionesintegradasPG17/Prisma/JWT/Nest/HTTP correctas, tipos/lint/build correctos. El runner sintético ejecuta el mismo callback antes de las pruebas funcionales delcatálogo.

**Pendiente:** autorización separada para preparar/revisar y ejecutar aplicadorDEV atómico con recibo y launcher explícito, coordinando cualquier interrupciónAPI. Este ensayo no habilita catálogo ni sustituye pruebas físicasAndroid/iPhone. El snapshot es consistente al momento delbackup; no implica queDEV deje de recibir cambios legítimos delworker mientras sigue activo.

## Key Learnings:

1. Un launcher que arma su propio móduloNest no hereda automáticamente los nuevos módulos deAppModule.
2. La ubicación de los perfiles privados no es fuente del estado real de las migraciones; el recibo de la base debe coincidir con el artefacto público correcto.
3. Unpreflight satisfactorio no equivale a backup, ensayo sobre copia restaurada ni autorización para aplicar cambios.

## Aplicación autorizada y verificada — 1 de diciembre de2026

El propietario autorizó explícitamente «ok aplica» tras explicar la interrupción breveAPI y el alcance: SQL009010DEV, habilitacióncatálogo, sin cambiar cuentas ni activar empresas pendientes. No autorizaGitHub/merge ni producción.

### Operación ejecutada

- `scripts/catalog-dev.ts` exige un backup verificado reciente bajo la carpeta privada y compara ambosSHA256 con el ensayo. Se ensayó primero su transacción real enPG17nuevo: fallo inyectado justo antes deCOMMIT revierte tablas, funciones yrecibo; segunda aplicación rechazada; recibo manipulado denegado.10comprobaciones correctas. En esta prueba se detectó que `array_agg(attname)` devuelve`name[]` sin parser dearray enpg; el plan de columnas usa`attname::text` para obtener`text[]` tipado, sin alterarSQLhistórico niSQL009010.
- Se validó el dueño del puerto3000 y el proceso de laAPI anterior antes de detenerlo. No se detuvieron PostgreSQL, Redis, workerSMTP niMetro.
- Se ejecutó `node --import tsx scripts/catalog-dev.ts --apply-approved-dev ..\WhatsCommerceEC_Backend <carpeta-backup-verificada>`: preflight, lock de mantenimiento, locks cortos de tablas anteriores, fingerprints y digest de roles/credenciales, SQL009+010 y creación de`wc_ops.catalog_receipt` dentro de **una sola transacción**. Sin diferencias de datos anteriores/roles/credenciales/perfiles. Solo se agregaron objetos de catálogo y su recibo; tablas nuevas vacías, sin datos deejemplo.
- El recibo administrativo conserva losSHA256 ensayados de009/010 y fecha deaplicación; `catalog-dev-applied.json` registra evidencia sinsecretos en la misma carpeta privada delbackup. No se reejecutóSQL000–008 niSQL007 y no se alteraron estados/cuentas/vínculos.
- Arranque actual desde `WhatsCommerceEC_Backend_RecoveryPublish`: `node --import tsx scripts/catalog-api-local.ts --serve ..\WhatsCommerceEC_Backend 3000`. Carga explícitamenteAuth/Companies/Catalog/Health y habilitaCATALOG solo en suconfiguración enmemoria; verifica recibo/RLS/grants antes deescuchar. ConservaSMTP y perfiles privados encheckoutprincipal, sin copiarlos ni crearoverlay. El launcher anterior`recovery-api-local.ts` permanece sin modificar como referencia, pero no es el procesoactivo.

### Verificación posterior

- `node --import tsx scripts/catalog-dev.ts --verify ..\WhatsCommerceEC_Backend`: correcto, en sololectura; recibo009010,seguridadFORCERLS/ACL,recibosanteriores ysinSQL007. Este es el comando adecuado después deaplicar: elpreflight deausencia debe bloquear un catálogo ya existente.
- `node --import tsx scripts/catalog-api-local.ts --check ..\WhatsCommerceEC_Backend 3000`: correcto sin iniciar otroservidor; configuración válida/recibo comprobado/SMTP conservado.
- `node --import tsx scripts/catalog-dev-smoke.ts ..\WhatsCommerceEC_Backend 3000`: ocho rutas existen y exigen autenticación401 con`no-store`; `CatalogRuntime`/Prisma usa elpool real`wc_tenant` y rechaza identidad/contexto aleatorios. No crea sesiones, lee productos reales ni modifica cuentas/datos, y no envíacorreo.
- `node --import tsx scripts/recovery-dev-smoke.ts 3000`: correcto; health200,verificación/complete vigentes,mínimo8,contexto denegado,invitaciones404,sin solicitarcorreos. No se solicitaron credenciales delpropietario ni se simuló su identidad.
- Backend:441unitarias30suites,59HTTP6suites,tipo/lint/build correctos;10pruebasPG reales específicas delaplicador. Las117integradasfuncionales anteriores se distinguen deestossmokeDEV y no se reemplazan por ellos. SQL000–008 permanecen intactos.
- API responde enLAN`192.168.115.109:3000`; Metro sigue en8081 y elworkerSMTP continúa siendo el procesoexistente. No se acreditan pruebas físicasAndroid/iPhone por conectividadLAN o exportación: el propietario debe abrir elcatálogo y verificar los flujos móviles nuevos.

Estado: catálogo habilitado enDEV, pendiente de aceptación visual/nativa delpropietario. Sincommit/push/PR/merge; sininventario, fotos, variantes ni flujo alternativo deactivación.
