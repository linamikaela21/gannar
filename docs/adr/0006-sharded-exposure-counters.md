# ADR-6 — Contadores de exposición fragmentados (shards) y orden fijo de locks

- **Estado:** Aceptada
- **Fecha:** 2026-12-18 (revisada 2026-12-19 tras las pruebas de carga)

## Contexto

Cada apuesta aceptada suma su liability (`potentialPayout − stake`) a la exposición de cada evento, de cada mercado y de la casa (global). En combinadas se imputa completa a cada evento y mercado. Ningún límite puede superarse nunca, ni bajo concurrencia.

Un contador por scope sería una **fila caliente**: todas las apuestas toman la fila `global`, así que el servicio entero se serializaría en un solo lock. A 1.000 RPS eso es el cuello de botella de todo el sistema.

## Decisión

- **Exposición del jugador:** columna `players.open_liability`, protegida por el lock de la fila del jugador que ya toma toda operación ([ADR-1](0001-postgres-single-source-of-truth.md)).
- **Evento, mercado y global:** tabla `exposure_shards(scope, scope_key, shard, used)` con **N shards por scope** (8 por defecto, configurable hasta 64). Cada shard tiene un cupo `limit / N`.
- **Camino rápido (sin esperas):** se toma **un** shard libre con cupo mediante `FOR UPDATE SKIP LOCKED`, preferentemente `hash(playerId) mod N`, y solo mientras ningún shard del scope supere su cupo. Como cada shard está bajo su cupo, `Σ used ≤ N × cupo ≤ límite`. Nunca espera un lock, así que no puede bloquearse.
- **Camino exacto (fragmentación):** si ningún shard tiene cupo pero el total del scope sí admite la apuesta, se bloquean **todos** los shards del scope en orden ascendente y se reparte la liability con el total exacto. Así no se rechaza una apuesta solo porque el cupo quedó repartido.
- **Rechazo desde el snapshot:** si `total + liability > límite`, se rechaza sin bloquear shards. Puede rechazar una apuesta que una liberación concurrente habría permitido; **nunca acepta de más**.
- **Saturación transitoria:** si todos los shards con cupo están bloqueados por apuestas en curso, se reintenta sin esperar locks durante un máximo de 2 s y después se responde `503 EXPOSURE_BUSY` **sin guardar la clave de idempotencia** ([ADR-4](0004-transactional-idempotency.md)), así que el proveedor reintenta. No se escala a bloquear todo el scope: una transacción así haría fallar a las demás y convertiría el scope global en una cola.
- **Shards al final de la transacción:** en `reserve` se escriben primero los efectos del jugador y la apuesta (dentro de un savepoint) y los shards compartidos se toman **al final**, para mantenerlos bloqueados el menor tiempo posible. Si la exposición rechaza, `ROLLBACK TO SAVEPOINT` deshace los efectos y se guarda el rechazo con su motivo. Cada ronda de intentos corre en su propio savepoint para no dejar locks sueltos de intentos fallidos.
- **Orden total de locks, en todas las operaciones:** jugador → apuesta → fila de la cola → shards en orden canónico (eventos ordenados → mercados ordenados → global; dentro de un scope, por número de shard). Una transacción solo **espera** locks mayores que todos los que ya tiene, así que no puede haber deadlocks. `settle`, `cancel` y la expiración liberan exactamente los shards registrados en `bets.exposure_claims`.
- **Cola por jugador en memoria (contrapresión):** cada proceso web ejecuta como máximo una transacción de dinero por jugador a la vez; las demás esperan en memoria, no ocupando una conexión del pool mientras esperan el lock de la fila. Si un jugador acumula más de `PLAYER_MAX_QUEUED` (16) peticiones en un proceso, se responde `429 PLAYER_BUSY` sin efectos y el proveedor reintenta. El lock de la base sigue siendo la garantía entre procesos; esta cola solo evita que un jugador muy activo acapare el pool y frene al resto.

## Alternativas descartadas

- **Un contador por scope.** Correcto pero serializa todo el tráfico en la fila `global`.
- **Contadores en Redis.** Ver [ADR-1](0001-postgres-single-source-of-truth.md): no son atómicos con el `COMMIT` del ledger.
- **Calcular la exposición con `SUM` sobre las apuestas abiertas.** Escanea en cada `reserve` y, para ser exacto bajo concurrencia, necesita aislamiento `SERIALIZABLE`, con reintentos masivos en el scope global.
- **Límites "aproximados" (comprobar y confirmar sin lock).** Permitirían superar un límite bajo concurrencia: es una condición eliminatoria.

## Consecuencias

- **Seguridad:** ningún scope puede superar su límite; los tests de integración lanzan 500 apuestas concurrentes sobre el mismo evento sin superar el límite ni producir deadlocks, y `verify:ledger` lo comprueba tras cada prueba de carga.
- **Precisión:** cerca del tope se puede rechazar de más (cupo fragmentado, o rechazo desde el snapshot). Es el precio de no serializar.
- **Rendimiento:** más shards reducen la contención en el scope global (en `load/results/` están las corridas con 8 y 64 shards). El límite real lo ponen el tiempo que cada transacción mantiene un shard y el tamaño del pool.
- Los clientes deben tratar `429` y `503` como reintentables; ninguna de las dos respuestas tiene efectos.
