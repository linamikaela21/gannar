# Diagrama 3 — Arquitectura de producción en AWS

Propuesta para correr GANNAR en AWS con la misma imagen del [Dockerfile](../../Dockerfile) y sin cambios de código. Los costos están en [aws-costs.md](../aws-costs.md). Hoy la demo corre en Vercel + Neon ([diagrama 1](architecture.md)).

```mermaid
flowchart TB
  provider["Proveedor de apuestas<br/>(API key en header)"]
  browser["Jugador / Operador<br/>(navegador)"]
  auth0["Auth0<br/>login + roles"]

  dns["Route 53<br/>gannar.example.com"]
  waf["AWS WAF<br/>rate limit por IP, reglas gestionadas"]

  subgraph vpc["VPC — 2 zonas de disponibilidad"]
    subgraph public["Subredes públicas"]
      alb["Application Load Balancer<br/>HTTPS (ACM)"]
      nat["NAT Gateway"]
    end

    subgraph private["Subredes privadas"]
      subgraph web["ECS Fargate — servicio web (autoscaling por CPU, ≥ 2 tareas en 2 AZ)"]
        webTask["apps/web (Next.js)<br/>/api/provider · /api/player<br/>/backoffice · /api/admin · /api/health"]
      end
      subgraph wrk["ECS Fargate — servicio worker (1 tarea permanente)"]
        workerTask["apps/worker<br/>liquidaciones + expiración de reservas<br/>(reemplaza after() + cron externo)"]
      end
      proxy["RDS Proxy<br/>pool compartido de conexiones"]
      subgraph rds["RDS for PostgreSQL — Multi-AZ"]
        primary[("Primaria (AZ a)<br/>única fuente de verdad")]
        standby[("Standby síncrona (AZ b)<br/>failover automático")]
      end
    end
  end

  secrets["Secrets Manager<br/>DATABASE_URL, hash de API key,<br/>secretos de Auth0 y de sesión"]
  cw["CloudWatch<br/>logs JSON, métricas, alarmas<br/>(health ?deep=1, backlog, 5xx)"]
  ecr["ECR<br/>imagen del Dockerfile"]

  provider -->|HTTPS| dns
  browser -->|HTTPS| dns
  dns --> waf --> alb
  alb -->|"health check /api/health"| webTask
  webTask --> proxy
  workerTask --> proxy
  proxy --> primary
  primary -.-|replicación síncrona| standby
  webTask -->|"salida a internet"| nat --> auth0
  browser -.->|login| auth0
  webTask -.-> secrets
  workerTask -.-> secrets
  webTask -.-> cw
  workerTask -.-> cw
  ecr -.->|imagen| webTask
  ecr -.->|imagen| workerTask
```

## Camino de una liquidación

```mermaid
sequenceDiagram
  participant P as Proveedor
  participant W as web (Fargate)
  participant DB as RDS (vía RDS Proxy)
  participant K as worker (Fargate)

  P->>W: POST /api/provider/settle
  W->>DB: INSERT settlement_inbox (PENDING) en la misma transacción que la clave de idempotencia
  W-->>P: 202 Accepted (el resultado ya está persistido)
  loop cada pocos cientos de ms
    K->>DB: reclama lotes con lease + SKIP LOCKED
    K->>DB: aplica pago, ledger y libera exposición (una transacción por resultado)
  end
  Note over K,DB: Si la tarea del worker cae, ECS la reinicia y el lease vencido<br/>devuelve el lote a la cola: nada se pierde ni se paga dos veces.
```

## Qué cambia respecto de Vercel + Neon

| Pieza en Vercel + Neon               | En AWS                                                 | Por qué                                                                                                                              |
| ------------------------------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `after()` + cron-job.org cada minuto | Servicio `worker` permanente (`apps/worker`)           | Sin dependencia de un tercero; el worker ya existe y usa el mismo código ([ADR-3](../adr/0003-durable-settlement-without-worker.md)) |
| Funciones serverless en una región   | Fargate con ≥ 2 tareas en 2 AZ detrás del ALB          | Una AZ caída no corta el servicio; la cola por jugador en proceso vuelve a ser efectiva en cada tarea                                |
| Neon Free (una primaria)             | RDS Multi-AZ con standby síncrona                      | Failover automático sin perder transacciones confirmadas                                                                             |
| Pooler de Neon                       | RDS Proxy                                              | El autoscaling multiplica los pools de cada tarea; el proxy los concentra y acelera el failover                                      |
| Rate limit por IP en Postgres        | AWS WAF (regla basada en tasa) + el límite en Postgres | WAF corta el abuso antes de llegar a la app; el límite en la base sigue como segunda barrera                                         |
| Logs de Vercel                       | CloudWatch Logs + alarmas                              | Alarma cuando `/api/health?deep=1` reporta `degraded`, cuando crece el backlog o suben los 5xx                                       |
| Variables de entorno de Vercel       | Secrets Manager, inyectados como variables en la tarea | Rotación sin redeploy de imagen                                                                                                      |

Auth0 se mantiene: las tareas salen a internet por el NAT Gateway para validar sesiones.
