# Costos estimados en AWS

> Estimación de orden de magnitud con precios on-demand de `us-east-1` (USD/mes, 730 h). Los precios son aproximados y deben confirmarse en la [AWS Pricing Calculator](https://calculator.aws/) antes de usarlos para decidir. La demo actual corre gratis en Vercel Hobby + Neon Free ([ADR-3](adr/0003-durable-settlement-without-worker.md)).

## Arquitectura propuesta en AWS

Misma aplicación, sin cambios de código: la imagen del [Dockerfile](../Dockerfile) se usa para la web y para el worker. Diagrama: [diagrams/aws.md](diagrams/aws.md).

- **ECS Fargate** — servicio `web` (Next.js: front, back office y API del proveedor) detrás de un **ALB**, con autoscaling por CPU.
- **ECS Fargate** — servicio `worker` (1 tarea permanente, `apps/worker`): reemplaza `after()` + cron externo.
- **RDS for PostgreSQL** Multi-AZ — única fuente de verdad ([ADR-1](adr/0001-postgres-single-source-of-truth.md)).
- **RDS Proxy** entre las tareas y la base: el autoscaling multiplica los pools de conexiones de cada tarea.
- **AWS WAF** delante del ALB: rate limit por IP para la API pública del jugador, antes de llegar a la app.
- **Secrets Manager** (API key hasheada, secretos de Auth0), **CloudWatch** (logs JSON y métricas). Auth0 se mantiene.

## Dimensionamiento

Medido en local: Next.js consume ~3 ms de CPU por petición, ~250 req/s por proceso Node. Para **1.000 RPS en pico** con margen (~50 %) se dimensionan 6 tareas web de 1 vCPU / 2 GB.

## Escenario A — pico de 1.000 RPS disponible 24/7

| Componente                  | Supuesto                                | USD/mes aprox. |
| --------------------------- | --------------------------------------- | -------------- |
| Fargate web                 | 6 × (1 vCPU, 2 GB)                      | ~215           |
| Fargate worker              | 1 × (0,5 vCPU, 1 GB)                    | ~18            |
| Application Load Balancer   | 1 ALB + ~5 LCU promedio                 | ~45            |
| RDS PostgreSQL              | `db.r6g.large` Multi-AZ                 | ~330           |
| Almacenamiento RDS          | 200 GB gp3 Multi-AZ + backups           | ~50            |
| RDS Proxy                   | 2 vCPU de la instancia × 0,015 USD/h    | ~22            |
| AWS WAF                     | 1 web ACL + 3 reglas + ~260 M req/mes¹  | ~165           |
| NAT Gateway                 | 1 NAT (salida a Auth0)                  | ~35            |
| CloudWatch Logs             | `LOG_LEVEL=warn` en producción (~50 GB) | ~25            |
| Secrets Manager, ECR, otros |                                         | ~10            |
| **Total**                   |                                         | **≈ 915**      |

¹ WAF cobra 0,60 USD por millón de peticiones. Se supone un promedio de 100 RPS (el pico de 1.000 RPS no se sostiene todo el mes); a 1.000 RPS sostenidos serían ~1.550 USD/mes solo de WAF. Si el costo pesa, el WAF puede aplicarse solo a las rutas públicas y dejar la API del proveedor (autenticada) fuera.

## Escenario B — tráfico de revisión / demo

| Componente          | Supuesto                        | USD/mes aprox. |
| ------------------- | ------------------------------- | -------------- |
| Fargate web         | 2 × (0,5 vCPU, 1 GB)            | ~36            |
| Fargate worker      | 1 × (0,25 vCPU, 0,5 GB)         | ~9             |
| ALB                 | 1 ALB, carga mínima             | ~20            |
| RDS PostgreSQL      | `db.t4g.small` Single-AZ, 20 GB | ~30            |
| RDS Proxy           | mínimo de 2 vCPU                | ~22            |
| AWS WAF             | 1 web ACL + 3 reglas, ~1 M req  | ~9             |
| NAT, logs, secretos |                                 | ~45            |
| **Total**           |                                 | **≈ 170**      |

## Riesgos de costo

- **Logs:** una línea JSON por petición a 1.000 RPS son cientos de GB/mes; la ingesta de CloudWatch (~0,50 USD/GB) puede superar al cómputo. Por eso producción usa `warn` y las decisiones ya quedan en `risk_decisions`.
- **Crecimiento del ledger y de `risk_decisions`:** son append-only. A 1.000 RPS sostenidos crecen decenas de GB por día; hace falta particionar por fecha y archivar a S3 (no implementado).
- **Base de datos:** es el componente que limita el escalado; si la contención crece, el siguiente paso es más vCPU en RDS (`r6g.xlarge`, ~2× costo) antes que agregar piezas como Redis ([ADR-6](adr/0006-sharded-exposure-counters.md)).
- **Savings Plans / instancias reservadas** a 1 año bajan Fargate y RDS ~30–40 %.
