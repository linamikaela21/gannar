# Diagrama 2 — Ciclo de vida de una apuesta

Secuencia `reserve → debit → settle` con los casos difíciles: un reintento concurrente, un resultado que llega antes del cobro y la liquidación asíncrona. Cada caja "transacción" es un único `BEGIN … COMMIT` en Postgres.

```mermaid
sequenceDiagram
  autonumber
  participant P as Proveedor
  participant API as /api/provider/*
  participant DB as Postgres
  participant W as Worker<br/>(after() / cron / apps/worker)

  Note over P,DB: 1) reserve — decisión de riesgo + reserva de fondos
  P->>API: POST reserve {reserveId, playerId, stake, selections}
  P-->>API: mismo reserve (reintento por timeout)
  rect rgba(79,168,232,0.12)
    API->>DB: BEGIN · INSERT idempotency_keys ON CONFLICT DO NOTHING
    Note right of DB: el reintento espera en el índice único<br/>hasta el COMMIT de la primera
    API->>DB: config vigente (por número de versión)
    API->>DB: players FOR UPDATE → señales, score, nivel, hard limits
    API->>DB: SAVEPOINT · saldo available→reserved · bet RESERVED · ledger RESERVE
    API->>DB: exposure_shards: SKIP LOCKED (o camino exacto) — orden fijo
    alt límite de exposición superado
      API->>DB: ROLLBACK TO SAVEPOINT · bet REJECTED + decisión con motivo
    end
    API->>DB: risk_decisions + respuesta guardada · COMMIT
  end
  API-->>P: 200 ACCEPTED / REJECTED (reasonCode)
  API-->>P: reintento → la misma respuesta (replayed)

  Note over P,DB: 2) settle llega ANTES que debit
  P->>API: POST settle {reserveId, result, payout}
  API->>DB: BEGIN · idempotency key · INSERT settlement_inbox PENDING · COMMIT
  API-->>P: 202 RECEIVED (el resultado ya está persistido)
  API-)W: after(): procesar ahora
  W->>DB: jugador → apuesta → inbox FOR UPDATE: apuesta aún RESERVED
  W->>DB: inbox WAITING_DEBIT (reintento con backoff)

  Note over P,DB: 3) debit confirma el cobro
  P->>API: POST debit {reserveId}
  API->>DB: BEGIN · key · jugador → apuesta · reserved −stake · ledger DEBIT · bet DEBITED · COMMIT
  API-->>P: 200 DEBITED
  API-)W: after(): procesar resultados pendientes

  Note over W,DB: 4) liquidación (lease + SKIP LOCKED, se revalida bajo lock)
  W->>DB: claim lote: lease_until = now()+30 s
  rect rgba(79,168,232,0.12)
    W->>DB: BEGIN · jugador → apuesta → inbox FOR UPDATE
    alt WON (payout ≤ potentialPayout)
      W->>DB: available +payout · ledger PAYOUT
    else LOST
      W->>DB: ledger SETTLE_LOSS (0)
    end
    W->>DB: liberar shards de exposición · bet SETTLED_* · inbox DONE · COMMIT
  end
  Note over W,DB: si el worker muere, el lease vence y otro lo retoma,<br/>el estado DONE impide un segundo pago
```

**Otros caminos (no dibujados)**

- `cancel` antes de `reserve` → `cancel_tombstones`; el `reserve` posterior se rechaza ([ADR-4](../adr/0004-transactional-idempotency.md)).
- Reserva sin `debit` tras 10 min → expira: `RESERVE_RELEASE`, libera exposición y el resultado en espera pasa a `DISCARDED` con motivo ([ADR-3](../adr/0003-durable-settlement-without-worker.md)).
- `cancel` de una apuesta `DEBITED` → `REFUND`. Cualquier otra transición → `409 INVALID_TRANSITION` sin efectos.
- Saturación: `429 PLAYER_BUSY` o `503 EXPOSURE_BUSY`, sin efectos y sin guardar la clave; el proveedor reintenta ([ADR-6](../adr/0006-sharded-exposure-counters.md)).

## Qué pasa ante fallos

| Fallo                                                    | Qué pasa                                                                                                                                               | Por qué no hay cobro doble ni saldo negativo                                       |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Se cae o reinicia una instancia web a mitad de `reserve` | Postgres revierte la transacción entera (clave de idempotencia incluida); el proveedor recibe error o timeout y reintenta, y lo atiende otra instancia | Nada quedó confirmado; el reintento empieza de cero                                |
| La instancia confirma pero la respuesta se pierde        | El reintento con el mismo `reserveId` devuelve la respuesta guardada (`idempotent-replayed: true`)                                                     | La clave se confirmó en la misma transacción que el efecto                         |
| Dos instancias reciben el mismo pedido a la vez          | La segunda espera en el índice único de `idempotency_keys` y después devuelve la respuesta de la primera                                               | `UNIQUE` en la clave y en `ledger_entries.idempotency_key`                         |
| Se cae el worker con un lote tomado                      | El lease vence (30 s) y otro proceso retoma los resultados                                                                                             | Bajo lock se revalida el estado del inbox: si ya está `DONE`, no se vuelve a pagar |
| Postgres no responde                                     | La API responde `503` con `retry-after` y `/api/health?deep=1` pasa a `503`; nada se acepta a medias                                                   | Sin base no hay decisión: no se acepta una apuesta sin poder reservar fondos       |
| No llega el cron de producción                           | Cada `settle`/`debit` ya dispara el worker con `after()`; lo pendiente queda en `settlement_inbox` y se aplica en el próximo tick                      | El resultado se guarda antes de responder `202`; nunca se borra                    |
| Saturación (jugador u exposición muy disputados)         | `429 PLAYER_BUSY` o `503 EXPOSURE_BUSY`, sin efectos y sin guardar la clave; el proveedor reintenta                                                    | Una respuesta transitoria no se memoriza                                           |
