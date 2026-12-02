# Acceso inicial y limpieza de fixtures — estado verificable

## Estado operativo posterior: habilitado en DEV local

Esta actualización sustituye los estados de preparación históricos de abajo. SQL011/012/013 se aplicaron atómicamente con `wc_ops.initial_access_receipt`, tras respaldo cifrado restaurado de18tablas y ensayo aislado con los datos actuales. El aplicador compara todos los datos previos, atributos/credenciales de roles existentes y perfiles antes/después; no crea usuarios empresariales ni activa empresas.

- Respaldo previo: `%LOCALAPPDATA%\WhatsCommerceEC\backups\2026-12-02T03-59-43-474Z-feb4b1eb`; evidencia `initial-access-dev-applied.json` fuera de Git.
- Respaldo posterior restaurado de21tablas y todos los perfiles, incluida la clave nueva: `%LOCALAPPDATA%\WhatsCommerceEC\backups\2026-12-02T04-07-40-789Z-f8abaafd`. No compartir backups, claves ni perfiles.
- Overlay `.env.initial-access-dev` únicamente en el checkout principal, ignorado porGit y conACL restringida al usuarioWindows/SYSTEM. No se copiaron ni sobrescribieron credenciales anteriores.
- API con acceso inicial y catálogo activos: `node --import tsx scripts/initial-access-local.ts --api ..\WhatsCommerceEC_Backend`. Worker separado: mismo script con`--worker`. Se verifican recibo y ACL antes de arrancar; no reintroducen invitaciones. `--check` verifica configuración; `--verify-mail` autentica al proveedor sin enviar correo; `--backup` genera y restaura un respaldo cifrado del estado vigente.
- SMTP real autenticado correctamente sin enviar mensajes. API comprobada: health200, login vacío400, cambio inicial vacío400, preparación sinJWT401. Worker arrancado contra RedisDEV. No se generaron fixtures enDEV ni se envió correo real.
- AdminWeb incorpora «Administrador y acceso inicial» para empresa pendiente, correo explícito y confirmaciones separadas de emisión/reenvío. Móvil discrimina el login temporal y abre «Cambiar contraseña inicial» sin guardar el pase en SecureStore, snapshot o rutas; lo elimina al salir/background. Un resultado incierto de cambio no se repite y exige comprobar login definitivo o nueva emisión autorizada.
- Prueba integrada nueva: `npm run test:initial-access:isolated` desde móvil.18comprobaciones con clientesTS web/móvil reales, Nest/Prisma/PG17/Redis7/BullMQ reales en contenedores nuevos y correo simulado: preparación, cola porreferencia, login restringido, cambio, activación, login comercial y logout. No acredita dispositivo físico ni entrega de correo al buzón.
- Verificación actual: backend468Jest+59e2e y89comprobaciones PG/HTTP/aplicador; AdminWeb68pruebas ybuild/tipos/lint correctos; móvil228Jest+3setup/tipos/lint yexportacionesAndroid/iOS correctas. Aceptación física y recepción real de correo aún pendientes.
- USAME se conservó como única empresa: `PENDING_ACTIVATION`, cero accesos preparados y cero emisiones tras la habilitación. El propietario debe indicar el correo del cliente desdeAdminWeb para iniciar el flujo. No se deriva del contacto ni se activa conSQL manual.

Los apartados siguientes conservan la trazabilidad de la preparación; sus pendientes de habilitación DEV, endpoints y clientes ya se resolvieron según esta sección. El esquema Prisma del catálogo sigue sin representar las tablas SQL complementarias de acceso inicial; se verifican medianteSHA256 enrecibo, inspección catalográfica y pruebasPG del aplicador. No usar `prisma db push` como sustituto.

Fuente funcional `../../docs/DERCAS.md`§22/23; contrato técnico inicial compartido§9. Rama local `feature/acceso-inicial-empresa`, creada preservando todoWIPdecatálogo/retiradainvitaciones. No publicación.

## Aprobado por el propietario

Plataforma indica elcorreoproporcionado porcliente; clave temporal aleatoria porcorreo, cambioobligatorio yactivacióninicialautomática alcompletarlo. Credencial24h, pase decambio15min acotadoalvencimientoinicial, reenvío60s/máximo3emisioneshora; restriccionesloginvigentes. Correo deacceso exclusivo porempresa paraadministradores yvendedores; eladministrador abarcatodaempresa/sucursales. No se reactivansuspendidas, invitaciones niSQL007. No sobrescribircontraseña decuentaexistente.

## Completado: limpiezaDEV autorizada

- Auditoríareadonly identificó71empresas conhuellacompleta delosfixtures `test/auth-real.ts`/`test/auth-real/support.ts`, nopornombreaislado. Únicaempresa fuera deesahuella: **USAME**, registrada manualmente.
- Dependencias:71membershipssolo deusuarios`auth-check-UUID@example.test`;0sucursales/invitaciones/emisiones/categorías/productos. No borrardatosdeesas tablas sihubieranexistido; elscriptbloquea cualquierreferencia nueva odesconocida.
- Se creó respaldoAES-GCM/DPAPI conACLprivada yse verificó restauraciónde18tablas/perfiles. Se ensayó exactamente el SQL deborrado enunclon sinredantes deejecutarloenDEV.
- `scripts/test-company-cleanup.ts --apply-approved-fixtures ..\WhatsCommerceEC_Backend`: eliminó71empresasy71vínculossintéticos, conservóUSAME ytodoslosusuarios, contraseñas, sesiones ylasdemás tablas/roles. TransacciónconIDsexactos/huellarevalidada/locks ycomparacióndehashesdelosdatosconservados, sinCASCADE/TRUNCATE ni borrarvolúmenes.
- Evidenciacifrada yrestauración bajo `%LOCALAPPDATA%\WhatsCommerceEC\backups\2026-12-02T03-20-00-074Z-90c80cd5`; `test-company-cleanup.json` contiene IDs ymetadatos, fuera deGit. Noexponerbackup/key/perfiles. Elbackup anterior decatálogo no se sobrescribió.
-11comprobacionesPG17aisladas ensayaron identidad/manualname/count/dependencia incorrectos conrollback yconservacióndeusuarios/empresa manual. No añadimosborrado general porREST/UI. Auditoríaposterior confirma0fixtures y1empresaconservada. Las3cuentas con múltiplesempresasenlaauditoríaprevia eran deesosfixtures; su retirada no cambia datosdeusuarios.

## Preparado: núcleo de acceso inicial, aún NO integrado

- `src/modules/initial-access/crypto.ts`: clavealeatoria32bytes, Argon2id enaplicación, envelopeAES-GCM parafuturooutboxconAAD separado yligado alaemisión, hashdepasepropósitoespecífico.
- `service.ts`: prepara solo recibos, autentica temporalmente con Argon2id y entrega solo `CHANGE_INITIAL_PASSWORD`, sin JWT ni sesión comercial. El login compartido carga las cuotas una sola vez y consulta el acceso temporal únicamente si no existe una identidad normal. No hay conexiones al boot ni escrituras repetidas automáticamente.
- `ports.ts`: especifica las obligaciones de autorización, identidad única, cuotas, consumo y activación atómicos. El adaptador SQL/RLS/Prisma está integrado en el runtime bajo configuración explícita; esa configuración aún no se ha aplicado a DEV.
- Pruebasunitarias utilizan unpuertoexplícitamentesimulado ycriptografía/Argon2reales; no acreditan persistenciaHTTP/PG, entregadecorreosniaceptaciónnativa.

## Implementado y probado: persistencia inicial, sin aplicar a DEV

- `prisma/sql/011_initial_access.sql`: reserva de correo por empresa, emisiones con hash Argon2id y payload cifrado, FORCE RLS y propietario interno `wc_initial_access_owner` NOLOGIN/NOBYPASSRLS. Índice único de pertenencia por usuario; si hay multivínculos históricos incompatibles, la migración falla y revierte sin modificarlos.
- Un bloqueo transaccional por correo compartido con un trigger de identidad impide que otra cuenta reclame una dirección reservada. Las cuentas existentes se rechazan sin cambiar su contraseña. El correo de contacto de la empresa permanece independiente.
- `012_initial_access_functions.sql`: preparación solo por plataforma con sesión/privilegio vigentes, cuotas concurrentes 60s/3h, invalidación por reenvío, consumo único y pase acotado por el vencimiento original. Completar crea identidad y vínculo `COMPANY_ADMIN` y activa la empresa en la misma transacción, sin sesión automática. Suspensión o vencimiento impiden completar.
- `src/modules/initial-access/persistence.ts`: gateways Prisma parametrizados con clientes separados `wc_platform` y `wc_identity`; ningún runtime recibe acceso directo a las nuevas tablas. Los errores SQL no se propagan al cliente.
- `npm run test:initial-access:postgres`: **86 comprobaciones correctas** en PostgreSQL17/Prisma/Argon2/Nest/HTTP reales, sin perfiles DEV ni envío de correo. Incluyen carreras de correo/consumo/cambio/reenvío, cuotas SQL, roles/contexto, sesión revocada, pase/correo/hash incorrectos, suspensión, vencimientos, rollback de activación y rechazo de históricos incompatibles conservándolos. La sección HTTP instrumenta el contador de cuotas; no acredita Redis real para el scope nuevo.
- SQL000–010 no se reescribieron. Las tablas nuevas son SQL complementario y se acceden mediante gateways, como recuperación; el modelo Prisma y su comprobación de diff de catálogo aún no representan este incremento. Antes de aplicarlo a DEV se requiere integrar su verificación incremental, preflight, respaldo/restauración, ensayo y recibo atómico del conjunto011/012/013.

## Implementado: endpoints y entrega asíncrona, todavía sin habilitación DEV

- `POST /api/platform/companies/{companyId}/initial-access` acepta solo `{ email }` y responde `202 { accessId, expiresAt }` tras persistencia. No devuelve contraseña ni confirma recepción de correo.
- `POST /api/platform/companies/{companyId}/initial-access/resend` no acepta cuerpo. El destinatario se obtiene de la reserva mediante una consulta autorizada en DB y se revalida dentro de la emisión; no lo controla el cliente.
- El login existente devuelve el DTO restringido cuando corresponde. `POST /api/auth/initial-access/complete` acepta `{ email, changeToken, password }` y devuelve204 sin sesión automática. JSON estricto, campos desconocidos/duplicados y cuerpos inesperados se rechazan. Un pase inicial no autoriza `/auth/me`.
- Configuración privada: `INITIAL_ACCESS_ENABLED=true` requiere autenticación, empresas y recuperación configuradas; `INITIAL_ACCESS_ENCRYPTION_KEY` exige32bytes/base64url canónico y debe ser distinta de las claves de autenticación y recuperación. Permanece deshabilitado por defecto. `initial-change-ip` usa10solicitudes/15min, separado de recuperación.
- `013_initial_access_delivery.sql`: gateway de destinatario autorizado y outbox con claim/finish, leases2min, máximo8intentos, backoff con jitter, limpieza de ciphertext al aceptar/cancelar/expirar/agotar reintentos. Jobs duplicados o leases obsoletos no finalizan otra entrega. Las pruebas verifican reclamación concurrente, lease vencido y rechazo del noveno intento.
- `scripts/initial-access-worker.ts`: worker explícito, no se inicia con la API. `npm run initial-access:worker` toma configuración del entorno privado del proceso. Cola `wc-initial-access`, solo `{ id }`; ni contraseñas, destinatarios ni payloads en Redis/BullMQ.
- Adaptadores de correo inicial Gmail API/SMTP con MIME/texto propios, sin reutilizar mensajes/códigos de recuperación. Remitente y transporte existentes se comparten; la clave de cifrado es independiente. Gmail usa `gmail.send` y endpoints HTTPS fijos; SMTP exigeTLS. Referencia consultada: https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send . Aceptación del proveedor no equivale a recepción; no se promete SMTP exactamente una vez. Si un reenvío coincide con una entrega ya iniciada, un correo obsoleto puede llegar, pero su credencial queda invalidada.
- Las pruebas unitarias del transporte simulan HTTP, no Gmail/SMTP reales. No se ejecutó el worker contra colas DEV ni se envió correo real. El launcher DEV aún debe cargar la nueva configuración privada después del ensayo operativo.

## Pendiente antes de usarlo enUSAME

### Verificación ejecutada del núcleo

- Backend: `build`, `typecheck` y `lint` correctos; 468 pruebas Jest en33suites y59pruebas e2e existentes en6suites correctas.
- Las16pruebas del núcleo inicial usan persistencia simulada con criptografía/Argon2id reales; las7nuevas de entrega simulan transporte. Los endpoints iniciales se verifican en el runner separado de86comprobaciones PG/HTTP, no en las59e2e históricas.
- `prisma:validate`, `prisma:sql:check` y `check:persistence` correctos; SQL histórico sin cambios. Estas comprobaciones no aplican SQL ni acreditan RLS nuevo.
- Auditoría DEV posterior en solo lectura: cero empresas fixture, USAME conservada y cero cuentas con múltiples empresas. No se emitieron contraseñas ni correos ni se activaron empresas durante esta verificación.
- El runtime ya incorpora `initial-change-ip` y el coordinador evita encadenar dos flujos de login con cuotas duplicadas. Falta verificar el scope nuevo con Redis real y las condiciones operativas del worker.

Noexiste todavía generación/envío decontraseñatemporal desdeAdminWeb ni pantalla decambioinicial enlazada al login móvil. Laempresa **continúa pendiente**, no secreó responsable ni seenviócorreo. No sehabilita comercio mientras estépendiente.

Falta: AdminWeb y móvil, verificación de Redis/BullMQ y aceptación con transporte real, representación/verificador incremental y preparación/ensayo/habilitación DEV con respaldo. El contrato técnico inicial§9 describía un estado anterior a011/012/013; la evidencia actual del incremento backend está en este documento. La autorización funcional ya existe para continuar; no sustituye las comprobaciones operativas ni permite activar empresas mediante SQL manual.

## Key Learnings:

1. Clasificarfixturepornombreúnicamente podría borrarnegocioslegítimos; se verificaron múltiplesmarcadores ydependencias antesdeborrar.
2. Limpiarempresas de prueba no requiere eliminarcuentas ni suscontraseñas/sesiones.
3. Una clave temporal necesita unaautorizacióndecambioseparada de sesionesnormales; el núcleo local por sísolo no habilitaaltasni activaciones.
