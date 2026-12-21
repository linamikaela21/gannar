# Architecture Decision Records

Cada ADR registra una decisión con su contexto, las alternativas descartadas y sus consecuencias. Formato: Contexto → Decisión → Alternativas descartadas → Consecuencias.

| #                                                  | Decisión                                                                   | Estado   |
| -------------------------------------------------- | -------------------------------------------------------------------------- | -------- |
| [ADR-1](0001-postgres-single-source-of-truth.md)   | Postgres como única fuente de verdad: saldos + ledger inmutable, sin Redis | Aceptada |
| [ADR-2](0002-backoffice-polling.md)                | Back office con polling cada 2–3 s, sin WebSockets                         | Aceptada |
| [ADR-3](0003-durable-settlement-without-worker.md) | Liquidación durable en Postgres sin procesos permanentes ni cola externa   | Aceptada |
| [ADR-4](0004-transactional-idempotency.md)         | Idempotencia transaccional y mensajes fuera de orden                       | Aceptada |
| [ADR-5](0005-risk-engine-and-versioned-config.md)  | Motor de riesgo por score + hard limits, con configuración versionada      | Aceptada |
| [ADR-6](0006-sharded-exposure-counters.md)         | Contadores de exposición fragmentados (shards) y orden fijo de locks       | Aceptada |
| [ADR-7](0007-no-demo-reset.md)                     | Sin reset de datos de demo                                                 | Aceptada |
| [ADR-8](0008-vercel-neon-demo-aws-production.md)   | Vercel + Neon gratis para la demo, AWS como arquitectura de producción     | Aceptada |
| [ADR-9](0009-persistent-player-level-and-roles.md) | Nivel de riesgo persistente del jugador y separación de roles              | Aceptada |

Diagramas: [arquitectura](../diagrams/architecture.md) · [flujo de una apuesta](../diagrams/bet-lifecycle.md) · [producción en AWS](../diagrams/aws.md).
