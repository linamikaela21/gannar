# Diagrama 1 — Arquitectura

Componentes desplegados y quién habla con quién. En producción todo corre en Vercel (`iad1`) + Neon (`us-east-1`); en local, `docker-compose.yml` levanta Postgres, varias réplicas web detrás de nginx (`WEB_REPLICAS`, 8 por defecto) y el worker como proceso.

```mermaid
flowchart LR
  subgraph clients["Clientes"]
    provider["Proveedor de apuestas<br/>(API key en header)"]
    player["Jugador<br/>(navegador)"]
    operator["Operador / Admin<br/>(navegador)"]
  end

  auth0["Auth0<br/>login + roles por claim"]
  cron["cron-job.org<br/>cada 1 min"]

  subgraph vercel["Vercel — apps/web (Next.js 16, serverless)"]
    providerApi["/api/provider/*<br/>reserve · debit · settle · cancel"]
    bff["/api/player/*<br/>BFF del front del jugador<br/>(cookie de sesión firmada + rate limit por IP)"]
    admin["/api/admin/* + /backoffice<br/>métricas, decisiones, reglas, simulador<br/>(polling 2,5 s)"]
    tick["/api/internal/worker/tick<br/>(secreto en header)"]
    health["/api/health"]
  end

  subgraph domain["Código compartido"]
    core["packages/core<br/>Money (bigint), máquina de estados,<br/>motor de riesgo, schemas zod<br/>— puro, sin I/O —"]
    db["packages/db<br/>casos de uso transaccionales,<br/>idempotencia, exposición, jobs"]
  end

  worker["apps/worker<br/>proceso en bucle<br/>(local / Docker / k6)"]

  subgraph neon["Neon Postgres — única fuente de verdad"]
    tables[("players · bets · ledger_entries (append-only)<br/>idempotency_keys · exposure_shards<br/>risk_config_versions · risk_decisions<br/>settlement_inbox · cancel_tombstones<br/>demo_matches · demo_event_results · rate_limits")]
  end

  provider -->|HTTPS| providerApi
  player -->|HTTPS| bff
  operator -->|HTTPS| admin
  operator -.->|login| auth0
  admin -.->|sesión + rol| auth0
  cron -->|POST| tick

  providerApi --> db
  bff --> db
  admin --> db
  tick --> db
  health --> db
  providerApi -.->|"after(): procesa el settle/debit recién llegado"| db
  worker --> db
  db --> core
  db -->|"pooled (PgBouncer, modo transacción)"| tables
```

**Cómo leerlo**

- El front del jugador y el proveedor llaman a los **mismos casos de uso** de `packages/db`: no hay un camino "de demo" con reglas distintas.
- Toda garantía financiera vive en Postgres ([ADR-1](../adr/0001-postgres-single-source-of-truth.md)): las réplicas web no tienen estado compartido entre sí.
- La liquidación tiene tres disparadores del mismo código: `after()` (inmediato), cron externo (respaldo durable) y `apps/worker` (local) ([ADR-3](../adr/0003-durable-settlement-without-worker.md)).
- El back office consulta por polling, sin conexiones persistentes ([ADR-2](../adr/0002-backoffice-polling.md)).
