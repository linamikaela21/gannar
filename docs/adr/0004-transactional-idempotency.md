# ADR-4 — Idempotencia transaccional y mensajes fuera de orden

- **Estado:** Aceptada
- **Fecha:** 2026-12-18

## Contexto

El proveedor reintenta ante timeouts y puede enviar la misma petición varias veces en paralelo. Además, los mensajes de una apuesta pueden llegar desordenados: `cancel` antes de `reserve`, `debit` antes de que el `reserve` se confirme, `settle` antes del `debit`. Cada reintento debe devolver la misma respuesta y no producir efectos nuevos.

## Decisión

- **Clave por operación y apuesta:** `reserve:{reserveId}`, `debit:{reserveId}`, `settle:{reserveId}`, `cancel:{reserveId}`.
- **La clave y los efectos se escriben en la misma transacción** (`runIdempotent` en `packages/db/src/idempotency.ts`):
  1. `INSERT INTO idempotency_keys … ON CONFLICT DO NOTHING` es lo primero que hace la transacción.
  2. Una petición concurrente con la misma clave queda bloqueada en el índice único hasta que la primera hace `COMMIT`, y entonces lee la respuesta guardada (`replayed: true`). Si la primera hizo `ROLLBACK`, la segunda procede como nueva.
  3. Se guarda un **hash del payload** (SHA-256 sobre JSON canónico). La misma clave con un payload distinto responde `409 IDEMPOTENCY_CONFLICT`.
  4. Se guardan el código HTTP y el cuerpo, de modo que un reintento recibe la respuesta original, incluso un rechazo de riesgo.
- **Respuestas transitorias no se guardan:** si la respuesta depende de un estado que todavía puede cambiar (p. ej. `debit` de una reserva que aún no existe, o una saturación temporal), se devuelve sin guardar la clave y el reintento se evalúa de nuevo.
- **Fuera de orden, resuelto con estado explícito:**
  - `cancel` antes de `reserve` deja un registro en `cancel_tombstones`; el `reserve` que llegue después se rechaza.
  - `settle` antes de `debit` queda en la cola como `WAITING_DEBIT` y se aplica cuando la apuesta está `DEBITED`, o se descarta con motivo si expira ([ADR-3](0003-durable-settlement-without-worker.md)).
  - Cualquier otra transición no válida de la máquina de estados (`packages/core/src/bet-state.ts`) responde `409 INVALID_TRANSITION` sin efectos.

## Alternativas descartadas

- **Guardar la clave en una transacción aparte (o en Redis) antes de ejecutar.** Si el proceso cae entre ambas, queda una clave "en curso" sin efectos o efectos sin clave, y hace falta un proceso de recuperación. Con una sola transacción no existe ese estado intermedio.
- **Deduplicar solo por `reserveId`, sin hash del payload.** No detecta que el proveedor reutilice un id con otro importe, que es justamente el caso peligroso.
- **Locks de sesión (`pg_advisory_lock`).** Incompatibles con el pooler de Neon en modo transacción.

## Consecuencias

- Los tests de integración lanzan 50 peticiones concurrentes con la misma clave y comprueban un único movimiento en el ledger; k6 verifica que cada reintento devuelve la respuesta original (`retry_mismatch == 0`).
- Las peticiones duplicadas simultáneas esperan a la primera en lugar de fallar: hay más latencia en ese caso, pero nunca dos efectos.
- `idempotency_keys` crece con el tráfico; en producción real necesitaría una política de retención (p. ej. purgar claves de apuestas ya liquidadas tras N días).
