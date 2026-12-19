# ADR-2 — Back office con polling, sin WebSockets

- **Estado:** Aceptada
- **Fecha:** 2026-12-18

## Contexto

El back office muestra jugadores, decisiones de riesgo y métricas que cambian con cada apuesta. El operador necesita verlos "casi en vivo", pero no requiere latencia de milisegundos. La aplicación se despliega en Vercel (funciones serverless), que no mantiene conexiones persistentes entre el servidor y el navegador.

## Decisión

- El panel consulta la API cada **2,5 s** (`POLL_MS` en `apps/web/src/app/backoffice/dashboard.tsx`) con `cache: 'no-store'`.
- Solo consulta con la pestaña visible (`document.visibilityState === 'visible'`); con la pestaña oculta no genera tráfico.
- Las listas usan **paginación por cursor** (no `OFFSET`), así que cada consulta cuesta lo mismo aunque la tabla crezca.
- Las consultas del back office son lecturas sin locks; no compiten con las transacciones de apuestas.

## Alternativas descartadas

- **WebSockets / Server-Sent Events desde Next.js.** Requieren un proceso que mantenga la conexión abierta; en Vercel serverless la función termina con la respuesta.
- **Servicio de tiempo real gestionado (Pusher, Ably, Supabase Realtime) o `LISTEN/NOTIFY` de Postgres.** Agregan otra dependencia y otra cuenta, y `LISTEN` necesita una conexión de sesión, incompatible con el pooler de Neon en modo transacción. El beneficio (bajar de ~2,5 s a ~100 ms) no cambia ninguna decisión del operador.

## Consecuencias

- Cada operador con el panel abierto genera unas pocas consultas cada 2,5 s: es carga predecible y acotada.
- Los datos pueden llegar con hasta ~2,5 s de retraso, suficiente para supervisar el riesgo.
- Si en el futuro se necesitara tiempo real, se puede cambiar el transporte sin tocar los endpoints de lectura.
