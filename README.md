# GANNAR — servicio de decisión de apuestas

Servicio que decide en tiempo real si acepta una apuesta (riesgo + límites) y mantiene los saldos consistentes, con front del jugador y back office.

| Entregable                 | Dónde                                                                                                                                              |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| App en producción (HTTPS)  | <https://gannar.vercel.app> (front) · `/backoffice` (back office) · `/api/health?deep=1`                                                           |
| Decisiones de arquitectura | [docs/adr/](docs/adr/README.md) (ADR-1…7)                                                                                                          |
| Diagramas                  | [arquitectura](docs/diagrams/architecture.md) · [flujo de una apuesta](docs/diagrams/bet-lifecycle.md) · [producción en AWS](docs/diagrams/aws.md) |
| Pruebas de carga           | [Resultados](#pruebas-de-carga) · scripts en [load/k6/](load/k6/) · salidas crudas en [load/results/](load/results/)                               |
| Endpoints de la API        | Swagger UI en [`/docs`](https://gannar.vercel.app/docs) · spec OpenAPI en `/api/openapi.json` ([fuente](apps/web/src/server/openapi.ts))           |
| Costos estimados en AWS    | [docs/aws-costs.md](docs/aws-costs.md)                                                                                                             |
| Uso de IA                  | [AI.md](AI.md)                                                                                                                                     |
| Guion del video            | [docs/video-script.md](docs/video-script.md)                                                                                                       |

## Cómo funciona (resumen)

- **El proveedor** llama a `POST /api/provider/{reserve,debit,settle,cancel}` con una API key (guardada como SHA-256, comparación en tiempo constante).
- **`reserve`** decide en una sola transacción de Postgres: idempotencia por `reserveId` + hash del payload, lock del jugador, score de riesgo 0–100 (nivel LOW/MEDIUM/HIGH/CRITICAL), hard limits (saldo, stake, cuota, payout, liability por jugador/evento/mercado/global) y reserva de fondos y exposición. Cada decisión queda registrada con su motivo, señales, límites evaluados y la versión de reglas usada.
- **`settle`** se persiste antes de responder (`202`) en `settlement_inbox` y lo aplica un worker con `SKIP LOCKED` + leases; si llega antes del `debit`, espera. Nunca se paga dos veces.
- **Saldos** en `NUMERIC` con `CHECK ≥ 0` y un **ledger append-only** (un trigger bloquea UPDATE/DELETE). `npm run verify:ledger` comprueba que el ledger y los saldos cuadran.
- **Reglas** versionadas y editables desde el back office (sin deploy); la siguiente apuesta usa la nueva versión. Una apuesta con alguna selección en vivo tiene topes más bajos (factor en vivo, 50 % por defecto).
- **Partidos de la demo con horario:** empieza uno nuevo **cada minuto**; se puede apostar desde 5 minutos antes con mercados previos, durante los 3 minutos en vivo solo con mercados en vivo (cuotas con más margen) y al terminar ya no. El partido termina para todos a la vez: el worker sortea el resultado una sola vez y liquida todas sus apuestas por el mismo camino que un `settle` del proveedor. La hora del servidor decide el estado.
- **Stack:** Next.js 16 (front, back office, API) · Postgres (Neon en producción) · worker Node · Auth0 · Vercel. Detalle y alternativas descartadas en los [ADRs](docs/adr/README.md).

## Requisitos

- Node.js ≥ 22 y npm
- Docker Desktop en ejecución (Postgres corre en un contenedor)

## Levantar el entorno local

```bash
# 1. Dependencias y variables de entorno
npm install
cp .env.example .env              # DATABASE_URL ya apunta al Postgres local

# 2. Clave del proveedor: copia PROVIDER_API_KEY_SHA256 en .env
#    (y PROVIDER_API_KEY si vas a usar el simulador por CLI)
npm run provider:key

# 3. Base de datos (Postgres 16 en localhost:55432) y migraciones
npm run db:up
npm run db:migrate

# 4. Worker de liquidaciones y expiración de reservas (terminal aparte)
npm run worker

# 5. Front del jugador + back office + API (terminal aparte)
npm run dev -w @gannar/web        # http://localhost:3000
```

- Front del jugador: <http://localhost:3000>
- Back office: <http://localhost:3000/backoffice> (requiere las variables `AUTH0_*` en `.env.local`; para probar sin Auth0 usa `AUTH_MODE=test`, nunca en producción)
- Health: <http://localhost:3000/api/health> (liveness) y <http://localhost:3000/api/health?deep=1> (base de datos, cola de liquidaciones y reservas vencidas)

Para un build de producción local: `npm run build` y luego `npm run start -w @gannar/web`.

## Comandos útiles

| Comando                                                               | Qué hace                                                                    |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `npm run check`                                                       | Formato, lint, typecheck, tests unitarios y de integración (requiere DB)    |
| `npm run test:unit` / `npm run test:int`                              | Solo unitarios / solo integración contra Postgres real                      |
| `npm run test:e2e`                                                    | Specs Playwright                                                            |
| `npm run verify:ledger`                                               | Verifica invariantes: saldos ≥ 0, sin movimientos duplicados, ledger cuadra |
| `npm run simulate -- --profile casual --players 5 --ticks 3 --settle` | Genera actividad contra la API HTTP (requiere `PROVIDER_API_KEY`)           |
| `docker compose down`                                                 | Detiene Postgres (los datos quedan en el volumen `pgdata`)                  |

Logs: web y worker escriben una línea JSON por evento en stdout; el nivel se controla con `LOG_LEVEL` (`debug`, `info`, `warn`, `error`).

## Despliegue (Vercel + Neon)

1. **Neon** (región `us-east-1`): crea el proyecto y copia dos connection strings: la _pooled_ (host con `-pooler`) y la directa.
2. **Migraciones** (desde tu máquina, con la URL directa):
   ```bash
   DATABASE_URL="<url directa de Neon>" npm run db:migrate
   ```
3. **Vercel**: importa el repo y en _Settings → General_ pon **Root Directory = `apps/web`** (la región `iad1` ya está en `apps/web/vercel.json`).
4. **Variables de entorno** en Vercel (_Production_):

   | Variable                                                                 | Valor                                   |
   | ------------------------------------------------------------------------ | --------------------------------------- |
   | `DATABASE_URL`                                                           | URL _pooled_ de Neon                    |
   | `PROVIDER_API_KEY_SHA256`                                                | hash que imprime `npm run provider:key` |
   | `WORKER_TICK_SECRET`                                                     | `openssl rand -hex 32`                  |
   | `PLAYER_SESSION_SECRET`                                                  | `openssl rand -hex 32`                  |
   | `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET`, `AUTH0_SECRET` | los de tu tenant Auth0                  |
   | `APP_BASE_URL`                                                           | `https://<tu-proyecto>.vercel.app`      |

   No definas `AUTH_MODE` en producción (la app se niega a arrancar con `AUTH_MODE=test`).

5. **Auth0**: agrega `https://<tu-proyecto>.vercel.app/auth/callback` a _Allowed Callback URLs_ y la URL base a _Allowed Logout URLs_.
6. **Worker** (Vercel no mantiene procesos): en [cron-job.org](https://cron-job.org) crea un job cada 1 minuto a `POST https://<tu-proyecto>.vercel.app/api/internal/worker/tick` con el header `Authorization: Bearer <WORKER_TICK_SECRET>`. Además, cada settle/debit se procesa en el momento con `after()`; el cron es el respaldo durable.
7. **Comprobar**: `https://<tu-proyecto>.vercel.app/api/health?deep=1` debe responder `"status":"ok"`.
8. **Prueba de carga** (opcional): guarda la clave en texto plano como secret `PROVIDER_API_KEY` del repo (_Settings → Secrets and variables → Actions_) y lanza _Actions → Load test_.

## Calidad y tests

- **Unitarios** (Vitest, `packages/core`): dinero en centavos `bigint`, máquina de estados completa, schemas, motor de riesgo y límites.
- **Integración** (Vitest contra Postgres real en Docker, `packages/db`): idempotencia con peticiones concurrentes, saldo insuficiente bajo concurrencia, exposición con cientos de reservas simultáneas sobre el mismo evento, settle antes del debit, worker que cae a mitad de lote sin doble pago, cambios de reglas.
- **E2E** (Playwright, con un calendario corto: un partido cada 10 s): apuesta aceptada/rechazada, liquidación automática al terminar el partido, acceso por rol al back office, jugadores y decisiones, editor de reglas, simulador.
- **CI** (GitHub Actions): formato, lint, typecheck, unitarios, integración, E2E y build en cada push.

## Pruebas de carga

Escenarios k6 en [load/k6/](load/k6/), ejecutados contra un stack local parecido a producción (`docker compose --profile stack up -d --build`: Postgres + N réplicas web + nginx + worker) con `bash load/run-local.sh <escenario>`. Tras cada corrida el script verifica la consistencia (saldos negativos, pagos duplicados, exposición vs. límite, `verify:ledger`). Solo se publican resultados reales; las salidas completas están en [load/results/](load/results/).

| Corrida (local)                                                              | Tráfico real logrado | p95 reserve | p99 reserve  | Errores                                   | Consistencia                                                                             |
| ---------------------------------------------------------------------------- | -------------------- | ----------- | ------------ | ----------------------------------------- | ---------------------------------------------------------------------------------------- |
| [uniform, baja carga](load/results/local-uniform.txt)                        | ~64 req/s            | 35 ms       | no exportado | 0 %                                       | —                                                                                        |
| [uniform, 100 RPS](load/results/local-uniform-100rps.txt)                    | ~104 req/s           | 40 ms       | **51 ms**    | 0 %                                       | `verify:ledger` ok, 0 saldos negativos, 0 pagos dobles                                   |
| [uniform, 250 RPS](load/results/local-uniform-250rps.txt)                    | ~235 req/s           | 1,28 s      | 2,01 s       | 0 %                                       | `verify:ledger` ok, 0 saldos negativos, 0 pagos dobles                                   |
| [uniform, 8 shards](load/results/local-uniform-shards8-pool4.txt)            | ~229 req/s           | 3,75 s      | no exportado | 0 %                                       | —                                                                                        |
| [uniform, 64 shards globales](load/results/local-uniform-shards64-pool4.txt) | ~246 req/s           | 2,2 s       | no exportado | 0 %                                       | `verify:ledger` ok, 0 saldos negativos, 0 pagos dobles                                   |
| [reserve objetivo 1.000 RPS](load/results/local-reserve-1000rps.txt)         | ~140 req/s           | 32 s        | 55 s         | 0,89 % (sin 5xx; 429 por jugador ocupado) | `verify:ledger` ok, 0 saldos negativos, 0 pagos dobles, exposición máx. 97.200 / 250.000 |

Desde esta corrección todos los resúmenes de k6 exportan p99 (`--summary-trend-stats` en `run-local.sh`) y cada escenario tiene el umbral `p(99)<300` del enunciado, que se informa tal cual pase o falle. Las corridas marcadas "no exportado" son anteriores a ese cambio.

**20.000 resultados por minuto, de punta a punta** ([settle-burst](load/results/local-settle-burst.txt)): el escenario primero coloca y debita 21.000 apuestas (fase no medida) y después envía solo los resultados del proveedor por HTTP a 350/s durante 60 s. Se recibieron **21.000/21.000** (0 % errores, p95 44 ms, **p99 104 ms**) y el worker los pagó todos dentro de la misma ventana: del primer resultado recibido al último pagado pasaron 60,0 s (**21.006 pagados por minuto**), sin cola pendiente al terminar. Después: 10.750 apuestas ganadas y 10.750 perdidas liquidadas, 0 pagos dobles, `verify:ledger` ok.

**Producción** (corrida corta y controlada, 60 s a 50 RPS contra <https://gannar.vercel.app>, Vercel Hobby + Neon Free; escenario `uniform`): [3.001 reservas](load/results/prod-uniform-50rps.txt), mediana 204 ms, p95 248 ms (p99 no exportado: corrida anterior al cambio), 0 % errores, sin 5xx; `verify:ledger` contra Neon tras la corrida: ok, sin violaciones. No se buscó el techo en producción para no agotar las cuotas del plan gratuito.

**Lectura honesta:** en esta máquina **no se alcanzaron los 1.000 RPS sostenidos**; el techo medido fue ~250 req/s con latencias altas bajo saturación. Lo que sí se sostuvo en todas las corridas es la corrección financiera: ningún saldo negativo, ningún cobro o pago duplicado, ningún límite de exposición superado y reintentos que siempre devuelven la respuesta original (`retry_mismatch = 0`). El cuello de botella medido es CPU de Node (~3 ms por petición en Next.js, todo el stack en un solo equipo junto a k6) y la contención en el scope global, que se mitigó con 64 shards globales y una cola por jugador en proceso con backpressure (`429`). En AWS se escala horizontalmente la capa web (ver el [diagrama de AWS](docs/diagrams/aws.md) y [docs/aws-costs.md](docs/aws-costs.md)).

## Limitaciones conocidas

- 1.000 RPS sostenidos no se demostraron en local (ver arriba).
- En producción (Vercel Hobby + Neon Free) el worker corre con `after()` y un cron externo cada minuto: una liquidación sin tráfico posterior puede tardar hasta ~1 min ([ADR-3](docs/adr/0003-durable-settlement-without-worker.md)). Con el front abierto, un partido terminado se liquida en segundos (la consulta de partidos dispara el worker con `after()`).
- Las cuotas en vivo no cambian durante el partido: tienen más margen que las previas, pero no siguen un marcador simulado.
- Sin reset de datos de demo: el ledger es la prueba de consistencia; para una demo limpia se crean jugadores nuevos ([ADR-7](docs/adr/0007-no-demo-reset.md)).
- Los pesos y umbrales del motor de riesgo son supuestos razonables para la prueba, no calibrados con datos reales ([ADR-5](docs/adr/0005-risk-engine-and-versioned-config.md)).
