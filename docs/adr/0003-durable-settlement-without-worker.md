# ADR-3 — Liquidación durable en Postgres sin procesos permanentes ni cola externa

- **Estado:** Aceptada
- **Fecha:** 2026-12-18

## Contexto

Los resultados (`settle`) pueden llegar antes que el cobro (`debit`), repetirse o llegar mientras un proceso se cae. Un resultado aceptado por la API no puede perderse, y un pago no puede aplicarse dos veces. El despliegue es Vercel Hobby + Neon Free (sin tarjeta de crédito): no hay procesos permanentes ni una cola gestionada incluida, y Vercel Cron en el plan Hobby no permite una frecuencia por minuto.

## Decisión

- **Inbox durable:** `settle` inserta el resultado en `settlement_inbox` (`reserve_id UNIQUE`) **dentro de la misma transacción** que su clave de idempotencia, y solo después responde. Un resultado confirmado al proveedor siempre está persistido.
- **Estados de la cola:** `PENDING` → `DONE`; `WAITING_DEBIT` si la apuesta aún no fue cobrada; `DISCARDED` (con motivo) si la reserva expiró o fue cancelada; `FAILED` tras 20 intentos o ante una inconsistencia (`PAYOUT_EXCEEDS_POTENTIAL`, `PLAYER_MISMATCH`). Nada se borra.
- **Leases + `FOR UPDATE SKIP LOCKED`:** cada worker reclama un lote disjunto y le pone `lease_until`. Si el worker muere, el lease vence y otro retoma las filas. Los errores inesperados se reintentan con backoff `min(60 s, 2^attempts)`.
- **El lease no es la garantía:** `processSettlement` vuelve a bloquear jugador, apuesta y fila de la cola y revisa el estado antes de pagar. Dos workers con la misma fila pagan una sola vez.
- **Una función, tres disparadores** (el mismo `runWorkerTick` de `packages/db/src/jobs.ts`):
  1. **`apps/worker`**: proceso Node en bucle, para local, Docker Compose y pruebas de carga.
  2. **`after()` de Next.js**: tras responder un `settle`/`debit`, la misma invocación procesa ese resultado. Es inmediato pero no se reintenta.
  3. **Cron externo** (cron-job.org, cada minuto) contra `POST /api/internal/worker/tick`, protegido con `WORKER_TICK_SECRET` (comparación en tiempo constante; sin secreto, el endpoint rechaza todo). Procesa lotes hasta vaciar la cola o agotar un presupuesto de 8 s. Es el respaldo durable.
- **Expiración de reservas huérfanas:** el mismo tick libera las reservas no cobradas tras 10 min (configurable): devuelve saldo y exposición y despierta los resultados en `WAITING_DEBIT` para descartarlos con motivo.

## Alternativas descartadas

- **Cola gestionada (SQS, Upstash QStash, Inngest).** Otra cuenta y otra fuente de verdad; el encolado y el `COMMIT` del resultado no serían atómicos, salvo con un patrón outbox que vuelve a necesitar una tabla en Postgres.
- **Worker permanente en Railway/Fly/Render.** Necesita tarjeta o un plan pago; se mantiene como opción (es exactamente `apps/worker`).
- **Procesar el `settle` dentro de la petición, sin cola.** No resuelve el caso "resultado antes del cobro" ni sobrevive a una caída a mitad del pago.
- **Vercel Cron.** En Hobby la frecuencia mínima es diaria.

## Consecuencias

- En el camino normal el pago se aplica en milisegundos (`after()`). Si `after()` falla, el resultado espera como máximo al siguiente tick del cron (~1 min). Para el proveedor la respuesta es la misma.
- Ticks solapados (cron + `after()` + otro cron) son seguros por leases, `SKIP LOCKED` y la revalidación bajo lock.
- La cola es consultable con SQL: `/api/health?deep=1` informa el tamaño de la cola y las reservas vencidas.
- Dependencia de un servicio externo gratuito (cron-job.org) para el respaldo; si cae, los resultados siguen persistidos y se procesan cuando vuelva o con el siguiente `after()`.
