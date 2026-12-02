# Invitaciones retiradas, datos preservados

El propietario confirmó «si, retira las invitaciones y manten los datos». DERCAS§19 sustituye los requisitos antiguos de emisión/aceptación, no los demás permisos empresariales ni recuperación. Implementación local en `refactor/retirar-invitaciones`, sobre el incremento de recuperación publicado; esta tarea no crea commits/push ni modifica los PR anteriores.

## Retiro funcional

- AppModule deja de importar el módulo de invitaciones. Se retiran controlador, servicio, persistencia, configuración habilitante, cuotas específicas y worker/CLI. No se registra otra ruta de creación de usuario.
- Rutas retiradas:POST `/api/auth/invitations/accept-new`, `/api/auth/invitations/accept`, `/api/platform/companies/:companyId/initial-invitation` y su `/resend`. Devuelven404; no hay un contrato de aceptación/reenvío alternativo.
- Configuración antigua `INVITATIONS_ENABLED=true` se rechaza. Se tolera únicamente `false` para perfiles históricos deshabilitados, sin introducir campos de invitaciones en la configuración validada. No hay una bandera para reactivar el módulo.
- Se retiran el runner/comando que ejecutaban el flujo de invitaciones y los tests específicos de la funcionalidad anterior; se agregan pruebas de ausencia de rutas y rechazo de habilitación. La guía anterior queda archivada.

## Conservación

No se modifica Prisma ni ningún SQL000–008. Permanecen tablas de invitaciones heredadas, usuarios, pertenencias, empresas, estados, metadatos, claves privadas y recibos. No DROP/DELETE/TRUNCATE, migraciones, restauraciones, purgas o rotaciones enDEV. Ningún envío de correo de prueba.

Registro empresarial sigue creando `PENDING_ACTIVATION`. No se crea usuario/sucursal/vínculo ni se activa una empresa al retirar invitaciones. Las empresas activas, pendientes y suspendidas no cambian. El nuevo aprovisionamiento del administrador, su contraseña y la autorización de activación se definirán aparte.

Login, refresh/logout, aislamiento y recuperación SMTP/SQL008 se mantienen. `wc_delivery` no se deshabilita ni cambia de credencial: sirve a recuperación. El SQL007 histórico no se aplica. Si otro entorno ya lo aplicó o conserva un worker antiguo, planificar su retiro operativo/permisos expresamente; esta tarea no modifica esos entornos ni finge revocar funcionesSQL allí.

## Evidencia ejecutada

- Tipos/lint/build correctos.268unitarias/23suites;59HTTP/6suites correctas, incluido AppModule real con404 en las cuatro rutas y variantes de mayúsculas/barra, y health200. Sin conexiones en esos tests de retiro.
- Prisma validate, SQL generado y contrato estático correctos; el modelo de diez tablas se conserva deliberadamente.
-67checksPostgreSQL17 de recuperación y75de Empresas/Prisma reales en bases nuevas correctos; sin datosDEV.
- Cliente móvilTS/Nest/Prisma/PG17/Redis7:25checks de recuperación correctos. Móvil138Jest+3setup/tipos/lint correctos, sin invitaciones expuestas previamente.
- AdminWeb48Vitest/tipos/lint/build correctos. Runner actualizado de empresas:23checksconNest/PG17/Redis7/Edge reales, registro pendiente, sin usuario/vínculo/activación nuevos, sin controles/rutas de invitación, sesión solo en memoria y sin Mailpit/correo. No equivale a aceptación nativaAndroid/iOS.

Los recuentos del backend cambian porque se retiraron pruebas de la funcionalidad eliminada y se agregaron pruebas del retiro; no son pruebas omitidas para ocultar fallos. El checkout operativo anterior ya excluía invitaciones y007estaba ausente. No se reinicia la API ni se despliega esta rama enDEV por inferencia. Checkouts/ramas antiguos se conservan como historial; no reactivar su WIP.
