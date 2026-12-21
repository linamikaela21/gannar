# ADR-7 — Sin reset de datos de demo

- **Estado:** Aceptada
- **Fecha:** 2026-12-19

## Contexto

El plan inicial incluía un botón de ADMIN para "resetear la demo" (vaciar apuestas, saldos y ledger) y dejar el entorno limpio antes de una revisión. El servicio se revisa precisamente por su consistencia financiera, y el ledger es la prueba de esa consistencia.

## Decisión

- **No hay reset.** El ledger y el historial de configuración de riesgo son append-only también en producción: los triggers rechazan `UPDATE`, `DELETE` y `TRUNCATE`, y ningún endpoint los evita.
- Para una demo limpia se **crean jugadores nuevos** desde el front del jugador o con el simulador; el back office pagina y filtra, así que la actividad anterior no estorba.
- El rol ADMIN conserva solo acciones que no reescriben historia: publicar una nueva versión de reglas y fijar el nivel de un jugador, ambas auditadas ([ADR-9](0009-persistent-player-level-and-roles.md)).

## Alternativas descartadas

- **Endpoint de reset protegido por rol ADMIN.** Necesita desactivar los triggers o un rol de base con permisos de borrado expuesto a la aplicación: un solo error de autorización borraría la evidencia de consistencia.
- **Reset "lógico" (marcar datos como archivados).** Complica todas las consultas y la verificación del ledger a cambio de una comodidad de demo.
- **Base de datos separada para demo.** Neon permite ramas, pero mantener dos entornos de producción duplica configuración y variables de Vercel sin aportar nada a la evaluación.

## Consecuencias

- `verify:ledger` puede ejecutarse en cualquier momento contra producción sobre **todo** el historial, incluido el tráfico de revisión.
- La base crece con cada demo y prueba de carga; con los volúmenes de la prueba cabe en Neon Free.
- Las pruebas de carga contra producción son cortas (~60 s) y usan jugadores propios para no mezclarse con la actividad manual.
