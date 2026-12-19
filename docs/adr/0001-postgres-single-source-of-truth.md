# ADR-1 — Postgres como única fuente de verdad: saldos + ledger inmutable

- **Estado:** Aceptada
- **Fecha:** 2026-12-18

## Contexto

La condición eliminatoria de la prueba es financiera: ningún cobro duplicado, ningún saldo negativo, ninguna regla de riesgo incumplida, con 1.000 RPS, reintentos, mensajes fuera de orden y caídas de procesos. Cada operación toca a la vez el saldo, el estado de la apuesta, la exposición de la casa y la respuesta guardada para reintentos. Si estas piezas viven en sistemas distintos, cualquier fallo entre dos escrituras deja un estado intermedio que hay que reconciliar.

## Decisión

- **Una sola base de datos transaccional (Postgres 16; Neon en producción)** guarda saldos, apuestas, ledger, claves de idempotencia, exposición, configuración de riesgo, decisiones y cola de liquidaciones. Cada operación del proveedor (`reserve`, `debit`, `settle`, `cancel`) es **una transacción**: o se aplican todos sus efectos o ninguno.
- **Saldos materializados con defensa en el esquema:** `players.available`, `reserved` y `open_liability` son `NUMERIC(18,2)` con `CHECK (… >= 0)`. Aunque la lógica fallara, la base rechaza un saldo negativo.
- **Ledger append-only:** `ledger_entries` tiene triggers que rechazan `UPDATE`, `DELETE` y `TRUNCATE`; cada movimiento guarda el saldo resultante (`available_after`, `reserved_after`) y una `idempotency_key UNIQUE`, de modo que el mismo movimiento no puede escribirse dos veces.
- **Dinero sin floats:** en el dominio (`packages/core/src/money.ts`) el dinero es `bigint` en centavos; en la base, `NUMERIC`. Las proporciones de la configuración son puntos básicos enteros.
- **Serialización por jugador:** toda operación que mueve dinero bloquea primero la fila del jugador (`SELECT … FOR UPDATE`) y después la apuesta, la cola y la exposición, siempre en ese orden (ver [ADR-6](0006-sharded-exposure-counters.md)).
- **Verificación independiente:** `npm run verify:ledger` comprueba que los saldos son ≥ 0, que no hay movimientos duplicados, que el ledger cuadra con los saldos y que ningún scope supera su límite de exposición. Se ejecuta al final de cada prueba de carga.

## Alternativas descartadas

- **Redis para saldos o contadores de exposición.** Sería más rápido para incrementos atómicos, pero obliga a coordinar dos almacenes: un `INCR` en Redis y un `COMMIT` en Postgres no son atómicos entre sí, y una caída entre ambos deja la caché y el ledger en desacuerdo. Además es otra pieza que operar y pagar. El problema de las filas calientes se resolvió dentro de Postgres con shards ([ADR-6](0006-sharded-exposure-counters.md)).
- **Saldo calculado solo desde el ledger (event sourcing puro).** Sumar movimientos en cada `reserve` es más lento bajo lock. Se guardan ambos (saldo materializado + ledger) y `verify:ledger` comprueba que coinciden.
- **SQLite o mocks para los tests de dinero.** No reproducen locks, `SKIP LOCKED` ni el aislamiento real. Los tests de integración corren contra Postgres en Docker.

## Consecuencias

- La garantía de consistencia viene de la base de datos, no del código de la aplicación: escalar horizontalmente la web (dos réplicas detrás de nginx en `docker-compose.yml`) no cambia la corrección.
- El techo de rendimiento es la contención sobre filas compartidas (el jugador, los shards de exposición) y el tamaño del pool de conexiones. Se mide con k6 en `load/` y se mitiga en [ADR-6](0006-sharded-exposure-counters.md).
- En Vercel se usa la connection string _pooled_ de Neon (PgBouncer en modo transacción): solo `SET LOCAL`, sin advisory locks de sesión ni prepared statements con nombre. La conexión directa se usa solo para migraciones.
