# Backend — WhatsCommerce EC

Decisión posterior aprobada: aplicar DERCAS§22 para nuevo aprovisionamiento de acceso inicial con contraseña temporal/cambio obligatorio/activación atómica y correo exclusivo por empresa. No reutilizar invitaciones/SQL007 ni recovery como alta. Las prohibiciones históricas de inventar sustitutos siguen aplicando a cualquier flujo fuera de§22. Limpieza específica de fixturesDEV aprobada en§23: solo huella verificable+backup/ensayo, preservar empresasmanuales/usuarios/credenciales y bloquear dependencias no sintéticas. No es autorización de borrado empresarial general.

Invitaciones retiradas por el propietario: aplicar DERCAS§19. Sin módulo/rutas/workers de invitación ni bandera de reactivación. Conservar tablas/modelos/datos y bytes de migraciones publicadas; SQL007 es histórico, no habilitarlo. No inventar alta administrativa ni activar empresas pendientes. Login y recuperación se mantienen.

Consultar `../AGENTS.md` y `../docs/DERCAS.md` (especificación vigente) en el workspace de contexto. El Word de `../Contexto/WhatsCommerce-EC-Documentacion-Dercas.docx` se conserva como antecedente. Si faltan las fuentes actuales, solicitarlas al orquestador antes de implementar negocio.

- NestJS modular, TypeScript estricto; separar dominio/casos de uso/adaptadores cuando existan casos reales.
- No inventar modelos, permisos, aislamiento multiempresa ni estados de negocio.
- Health es liveness pública, no readiness ni verificación de PostgreSQL/Redis.
- No conectar Prisma ni BullMQ al boot de esta base; no crear migraciones o jobs ficticios.
- No registrar secretos. Ejecutar build, typecheck, lint, test, test:e2e y comprobaciones Prisma.
- No commits/publicación sin autorización expresa; no editar otros repositorios.
