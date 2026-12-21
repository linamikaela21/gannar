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
| Mobile, accesibilidad, SEO | [Resultados de Lighthouse](#mobile-accesibilidad-seo-y-lighthouse) · reportes en [docs/lighthouse/](docs/lighthouse/)                              |
| Uso de IA                  | [AI.md](AI.md)                                                                                                                                     |
| Video de la demo           | [docs/demo-video.mp4](docs/demo-video.mp4) (producción, 3 min, con voz en off y subtítulos)                                                        |

## Cómo funciona (resumen)

- **El proveedor** llama a `POST /api/provider/{reserve,debit,settle,cancel}` con una API key (guardada como SHA-256, comparación en tiempo constante).
- **`reserve`** decide en una sola transacción de Postgres: idempotencia por `reserveId` + hash del payload, lock del jugador, score de riesgo 0–100 (nivel LOW/MEDIUM/HIGH/CRITICAL), hard limits (saldo, stake, cuota, payout, liability por jugador/evento/mercado/global) y reserva de fondos y exposición. Cada decisión queda registrada con su motivo, señales, límites evaluados y la versión de reglas usada.
- **`settle`** se persiste antes de responder (`202`) en `settlement_inbox` y lo aplica un worker con `SKIP LOCKED` + leases; si llega antes del `debit`, espera. Nunca se paga dos veces.
- **Saldos** en `NUMERIC` con `CHECK ≥ 0` y un **ledger append-only** (un trigger bloquea UPDATE/DELETE). `npm run verify:ledger` comprueba que el ledger y los saldos cuadran.
- **Reglas** versionadas y editables desde el back office (sin deploy); la siguiente apuesta usa la nueva versión. Una apuesta con alguna selección en vivo tiene topes más bajos (factor en vivo, 50 % por defecto).
- **Partidos de la demo con horario:** empieza uno nuevo **cada minuto**; se puede apostar desde 5 minutos antes con mercados previos, durante los 3 minutos en vivo solo con mercados en vivo (cuotas con más margen) y al terminar ya no. El partido termina para todos a la vez: el worker sortea el resultado una sola vez y liquida todas sus apuestas por el mismo camino que un `settle` del proveedor. La hora del servidor decide el estado.
- **Stack:** Next.js 16 (front, back office, API) · Postgres (Neon en producción) · worker Node · Auth0 · Vercel. Detalle y alternativas descartadas en los [ADRs](docs/adr/README.md).

## Reglas de riesgo y niveles

Cada `reserve` calcula un **score de 0 a 100** = Σ peso × señal (cada señal entre 0 y 1). Los valores son los de la configuración por defecto; todos se editan desde el back office (_Reglas_) y cada cambio crea una versión nueva con autor, motivo y diff ([ADR-5](docs/adr/0005-risk-engine-and-versioned-config.md)).

| Señal                   | Qué mide                                                                 | Peso |
| ----------------------- | ------------------------------------------------------------------------ | ---: |
| Exposición del jugador  | (liability abierta + la de esta apuesta) / tope de liability del jugador |   25 |
| Frecuencia de apuestas  | apuestas en la ventana de 60 s / 10                                      |   15 |
| Salto de monto          | stake contra su promedio móvil (EWMA); satura a 10×                      |   15 |
| Pago potencial          | potential payout / 10.000                                                |   15 |
| Concentración en evento | exposición del evento más cargado / tope por evento                      |   10 |
| Apuestas en vivo        | selecciones en vivo / selecciones                                        |   10 |
| Utilización de la casa  | exposición global / tope global                                          |   10 |

| Nivel    | Score   | Factor sobre los topes de stake, pago y liability del jugador |
| -------- | ------- | ------------------------------------------------------------- |
| LOW      | < 20    | 100 %                                                         |
| MEDIUM   | 20 – 39 | 100 %                                                         |
| HIGH     | 40 – 59 | 50 %                                                          |
| CRITICAL | ≥ 60    | 10 % (con 0 % rechaza todo: `RISK_LEVEL_BLOCKED`)             |

- **Hard limits, siempre, después del score:** saldo disponible; stake entre 1,00 y 5.000; pago potencial ≤ 50.000; cuota ≤ 500; liability por jugador ≤ 20.000, por evento ≤ 250.000, por mercado ≤ 100.000 y global ≤ 5.000.000. Los de jugador se multiplican por el factor del nivel.
- **En vivo:** si la apuesta tiene alguna selección en vivo, los topes del jugador se multiplican además por el factor en vivo (50 %; con 0 se rechaza con `LIVE_BLOCKED`).
- **Por qué así:** el score no rechaza por sí solo, **solo achica los topes**, así una señal mal calibrada nunca afloja un límite. Los límites de la casa se reservan de forma atómica en Postgres, así que ni con cientos de apuestas simultáneas se superan.
- **Nivel del jugador (persistente):** además del nivel de cada apuesta, el jugador tiene el suyo. **Sube en el acto** con una solicitud más riesgosa y **baja un escalón** recién después de 24 h (editable) sin solicitudes de ese nivel. Los topes usan el **más estricto** de los dos, así una apuesta chica no "lava" un riesgo detectado. Un ADMIN puede fijarlo a mano (con motivo, auditado) ([ADR-9](docs/adr/0009-persistent-player-level-and-roles.md)).
- **Cada rechazo** guarda `reasonCode`, el límite que falló, el valor observado contra el efectivo, todas las señales y la versión de reglas usada.

## Decisiones y alternativas

| Decisión                                               | Alternativa descartada                        | Por qué                                                                                                                                  |
| ------------------------------------------------------ | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Postgres como única fuente de verdad                   | Redis para saldos o exposición                | Un `INCR` no es atómico con el `COMMIT` del ledger ([ADR-1](docs/adr/0001-postgres-single-source-of-truth.md))                           |
| Back office con polling cada 2–3 s                     | WebSockets / SSE                              | Vercel serverless no mantiene conexiones ([ADR-2](docs/adr/0002-backoffice-polling.md))                                                  |
| `settlement_inbox` + `after()` + cron                  | Cola externa (SQS) y worker permanente        | Encolar y confirmar no serían atómicos; sin plan pago ([ADR-3](docs/adr/0003-durable-settlement-without-worker.md))                      |
| Idempotencia en la misma transacción que el efecto     | Clave aparte o dedup solo por id              | Sin estado "en curso" que recuperar tras una caída ([ADR-4](docs/adr/0004-transactional-idempotency.md))                                 |
| Score ponderado + hard limits, config versionada       | Modelo de ML, motor de reglas genérico        | Explicable y auditable, sin datos para entrenar ([ADR-5](docs/adr/0005-risk-engine-and-versioned-config.md))                             |
| Contadores de exposición fragmentados                  | Un contador por scope o `SUM` en cada apuesta | Un contador serializa todo; `SUM` exige `SERIALIZABLE` ([ADR-6](docs/adr/0006-sharded-exposure-counters.md))                             |
| Sin reset de datos de demo                             | Endpoint de reset para ADMIN                  | Habría que desactivar el ledger append-only ([ADR-7](docs/adr/0007-no-demo-reset.md))                                                    |
| Nivel persistente del jugador + override de ADMIN      | Nivel = el de la última apuesta               | Un riesgo detectado no se borra con una apuesta chica; cero lecturas extra ([ADR-9](docs/adr/0009-persistent-player-level-and-roles.md)) |
| Vercel + Neon gratis para la demo, AWS para producción | Desplegar ya en AWS o en una VM               | Costo cero y HTTPS sin infraestructura; una VM sola no sobrevive a una caída ([ADR-8](docs/adr/0008-vercel-neon-demo-aws-production.md)) |

## Roles del back office

| Rol      | Puede                                                                                                 |
| -------- | ----------------------------------------------------------------------------------------------------- |
| OPERATOR | Ver jugadores, niveles, decisiones, métricas y las reglas (solo lectura); correr el simulador         |
| ADMIN    | Todo lo anterior + publicar versiones de reglas y fijar el nivel de un jugador (con motivo, auditado) |

La API aplica los roles (`401` sin sesión, `403` sin el rol), no solo la interfaz. Cada cambio guarda el autor con su identidad estable de Auth0 (`sub`) además del nombre.

## Por qué Vercel + Neon y no AWS (todavía)

La consigna deja AWS como opcional y pide una URL accesible hasta la revisión. Vercel + Neon dan HTTPS, despliegue por push e instancias sin estado (si una cae, otra atiende) a **costo cero**, y dejaron los 3 días para lo que más pesa: la consistencia del dinero. El costo es que la demo no tiene worker permanente, ni base con failover, ni escala para 1.000 RPS; eso es lo que resuelve la [arquitectura de AWS](docs/diagrams/aws.md), con la misma imagen y el mismo código. Detalle en [ADR-8](docs/adr/0008-vercel-neon-demo-aws-production.md).

## Supuestos

- El proveedor es un sistema confiable: se autentica con API key, y sus cuotas y pagos se validan (pago ≤ stake × cuotas) pero no se ponen en duda.
- `reserveId` es único por apuesta y el proveedor reintenta con el mismo payload ante timeouts o `5xx`/`429`.
- Moneda única (USD) con 2 decimales; las cuotas tienen hasta 4 decimales.
- La exposición de una apuesta es `pago potencial − stake`; en una combinada se imputa completa a cada evento y mercado (conservador).
- Una reserva sin `debit` expira a los 10 min y libera fondos y exposición.
- Los partidos, cuotas y resultados de la demo son simulados; los pesos y topes del riesgo son razonables para la prueba, no calibrados con datos reales.

## Observabilidad y resiliencia

- **Por qué se rechazó una apuesta:** cada decisión queda en `risk_decisions` y se ve en el back office (_Decisiones_ → _Ver_): motivo, límite que falló con valor observado y efectivo, señales con su detalle, nivel y versión de reglas.
- **En qué se va el tiempo:** cada decisión guarda los milisegundos por fase (`lockMs` espera del lock del jugador, `configMs`, `scoreMs`, `limitsMs`, `exposureMs` reserva de exposición, `writeMs`), visibles en el detalle de la decisión, y cada respuesta lleva `server-timing` y `x-request-id`. Los logs son una línea JSON por petición con operación, resultado, motivo y latencia. El back office muestra p50/p95.
- **Si se cae o reinicia una instancia:** las instancias no guardan estado. Una transacción a medias se revierte entera y el proveedor reintenta; el reintento devuelve la respuesta guardada si ya se había confirmado. Un resultado ya recibido está en `settlement_inbox` y otro proceso lo aplica cuando vence el lease. Detalle en [qué pasa ante fallos](docs/diagrams/bet-lifecycle.md#qué-pasa-ante-fallos).

## Costo mensual estimado en AWS

Con la carga descrita (picos de 1.000 RPS y 20.000 resultados por minuto), en `us-east-1` y precios on-demand ([detalle y supuestos](docs/aws-costs.md), [diagrama](docs/diagrams/aws.md)):

| Escenario                                        | Qué incluye                                                                                                         | USD/mes |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- | ------: |
| A: producción, pico de 1.000 RPS disponible 24/7 | ALB + WAF, ECS Fargate (web autoescalable + worker), RDS Postgres Multi-AZ + RDS Proxy, CloudWatch, Secrets Manager |   ≈ 915 |
| B: tráfico de revisión / demo                    | La misma arquitectura en tamaño mínimo (2 tareas web chicas, RDS Single-AZ)                                         |   ≈ 170 |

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

| Comando                                                               | Qué hace                                                                                |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `npm run check`                                                       | Formato, lint, typecheck, tests unitarios y de integración (requiere DB)                |
| `npm run test:unit` / `npm run test:int`                              | Solo unitarios / solo integración contra Postgres real                                  |
| `npm run test:e2e`                                                    | Specs Playwright                                                                        |
| `npm run lighthouse`                                                  | Lighthouse en modo móvil contra el build local, con umbrales (falla si un puntaje baja) |
| `npm run verify:ledger`                                               | Verifica invariantes: saldos ≥ 0, sin movimientos duplicados, ledger cuadra             |
| `npm run simulate -- --profile casual --players 5 --ticks 3 --settle` | Genera actividad contra la API HTTP (requiere `PROVIDER_API_KEY`)                       |
| `docker compose down`                                                 | Detiene Postgres (los datos quedan en el volumen `pgdata`)                              |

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
- **Mobile** (proyecto Playwright `mobile`, Pixel 7 y 360 px): sin scroll lateral en el front y en las 6 pantallas del back office, barra de cupón, aviso de resultado, menú del back office y auditoría de accesibilidad con axe (WCAG 2.1 AA) en cada pantalla.
- **SEO** (`seo.spec.ts`): `robots.txt`, `sitemap.xml`, descripción, canónica, Open Graph, ícono y `noindex` en back office y login.
- **CI** (GitHub Actions): formato, lint, typecheck, unitarios, integración, E2E y build en cada push.

## Mobile, accesibilidad, SEO y Lighthouse

La interfaz es **mobile first**: la base del CSS es un teléfono de 360 px y desde 52rem se agrega el escritorio. En el teléfono, el front del jugador muestra una barra de cupón fija abajo y el resultado de cada apuesta como un aviso flotante. Si la apuesta se acepta, el aviso se cierra solo a los 4 s. Si se rechaza, queda en pantalla hasta cerrarlo, porque explica el motivo. El back office pliega su menú detrás de un botón y sus tablas se desplazan dentro de cada tarjeta.

**El front del jugador no pide login, a propósito.** Es una demo sin cuentas: cada navegador crea sus jugadores y los guarda en una cookie firmada (HMAC, httpOnly). La API solo actúa sobre esos jugadores y limita las altas por IP. El login con Auth0 es solo para el back office.

Lighthouse en modo móvil sobre `/` (3 corridas, mediana; reportes completos en [docs/lighthouse/](docs/lighthouse/)):

| Entorno                           | Rendimiento | Accesibilidad | Buenas prácticas | SEO | LCP   | TBT   | CLS |
| --------------------------------- | ----------: | ------------: | ---------------: | --: | ----- | ----- | --- |
| Local (`next start`, este commit) |          98 |           100 |              100 | 100 | 2,5 s | 40 ms | 0   |
| Producción antes de este commit   |          99 |           100 |               96 | 100 | 2,0 s | 20 ms | 0   |

En producción, una de las tres corridas dio Rendimiento 87, con un salto de diseño (CLS) de 0,21. Pasaba lo mismo en local y está corregido en este commit: mientras cargan los partidos, la lista reserva una pantalla completa, así lo que viene después arranca fuera de la vista. Las 96 de Buenas prácticas eran un 404 de `/favicon.ico`, que ahora resuelve `icon.svg`. Los umbrales de `npm run lighthouse` son Rendimiento ≥ 90, Accesibilidad ≥ 95, Buenas prácticas ≥ 95 y SEO ≥ 95. Para correrlo hace falta Chrome; con el Chromium de Playwright se usa `CHROME_PATH`.

El gris de texto secundario de la marca (`#7d7e97`) no llega al contraste mínimo de WCAG AA (4,5:1) sobre las superficies oscuras. El texto usa `#a3a5bd` (5,25:1 o más); el token de marca queda para lo que no es texto.

## Pruebas de carga

> **Para la demo no se llegó a cumplir el objetivo de 1.000 RPS con p99 < 300 ms.** El máximo medido es ~250 req/s en local y ~200 RPS en producción (Vercel Hobby + Neon Free). Lo que sí se demostró en todas las corridas es que el dinero queda consistente aun bajo sobrecarga. Cómo se llegaría a 1.000 RPS: [arquitectura de AWS](docs/diagrams/aws.md).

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

**Producción** (<https://gannar.vercel.app>, Vercel Hobby + Neon Free con autoscaling 0,25–2 CU; escenario `uniform`, 60 s por escalón, k6 corriendo desde una PC en Sudamérica hacia `iad1`):

| Corrida                                                               | Reservas | Mediana |    p95 |     p99 | Errores                                  |
| --------------------------------------------------------------------- | -------: | ------: | -----: | ------: | ---------------------------------------- |
| [50 RPS](load/results/prod-uniform-50rps.txt)                         |    3.001 |  204 ms | 248 ms | no exp. | 0 %                                      |
| [100 RPS](load/results/prod-uniform-100rps.txt)                       |    6.000 |  218 ms | 283 ms |  393 ms | 0 %                                      |
| [200 RPS](load/results/prod-uniform-200rps.txt)                       |   12.001 |  209 ms | 256 ms |  334 ms | 0 %                                      |
| [200 RPS, primer intento](load/results/prod-uniform-200rps-first.txt) |   10.095 |   9,6 s | 19,0 s |  25,9 s | 66 % (`503`), 1.906 iteraciones perdidas |
| [300 RPS](load/results/prod-uniform-300rps.txt)                       |   12.740 |   8,5 s | 17,8 s |  24,5 s | 72 % (`503`), 5.261 iteraciones perdidas |

- **Techo de la demo: ~200 RPS.** A 200 RPS se sostiene con p95 < 300 ms cuando la base ya escaló; el primer intento a 200 RPS (recién salido de 100 RPS) y las dos corridas a 300 RPS saturaron Neon: las respuestas fueron `503 EXPOSURE_BUSY` (scope `global`) y `503 TEMPORARILY_UNAVAILABLE`, es decir, el sistema **rechaza en vez de aceptar a ciegas**. Ningún `500`.
- **El piso de ~180 ms es red**, no servidor: es la latencia mínima de todas las corridas (ida y vuelta desde la PC de prueba a Virginia). Por eso p99 < 300 ms no se cumple desde acá aunque el servidor tarde decenas de ms; la medición válida es desde la misma región (por ejemplo el workflow _Load test_ de GitHub Actions o un k6 en AWS).
- **Consistencia después de todo el escalonado:** `verify:ledger` contra Neon → [ok, sin violaciones](load/results/prod-staged-verify-ledger.json), y `/api/health?deep=1` en `ok` sin liquidaciones pendientes ni fallidas.
- El cuello es la base (2 CU es el máximo del plan gratuito), no el código: es lo que la [arquitectura de AWS](docs/diagrams/aws.md) resuelve con RDS más grande + RDS Proxy y la capa web autoescalable.

**Lectura honesta:** en esta máquina **no se alcanzaron los 1.000 RPS sostenidos**; el techo medido fue ~250 req/s con latencias altas bajo saturación. Lo que sí se sostuvo en todas las corridas es la corrección financiera: ningún saldo negativo, ningún cobro o pago duplicado, ningún límite de exposición superado y reintentos que siempre devuelven la respuesta original (`retry_mismatch = 0`). El cuello de botella medido es CPU de Node (~3 ms por petición en Next.js, todo el stack en un solo equipo junto a k6) y la contención en el scope global, que se mitigó con 64 shards globales y una cola por jugador en proceso con backpressure (`429`). En AWS se escala horizontalmente la capa web (ver el [diagrama de AWS](docs/diagrams/aws.md) y [docs/aws-costs.md](docs/aws-costs.md)).

## Limitaciones conocidas

- 1.000 RPS sostenidos no se demostraron ni en local (~250 req/s) ni en producción (~200 RPS con Neon Free); bajo sobrecarga el sistema responde `503`/`429` y el dinero queda consistente (ver arriba).
- En producción (Vercel Hobby + Neon Free) el worker corre con `after()` y un cron externo cada minuto: una liquidación sin tráfico posterior puede tardar hasta ~1 min ([ADR-3](docs/adr/0003-durable-settlement-without-worker.md)). Con el front abierto, un partido terminado se liquida en segundos (la consulta de partidos dispara el worker con `after()`).
- Las cuotas en vivo no cambian durante el partido: tienen más margen que las previas, pero no siguen un marcador simulado.
- Sin reset de datos de demo: el ledger es la prueba de consistencia; para una demo limpia se crean jugadores nuevos ([ADR-7](docs/adr/0007-no-demo-reset.md)).
- Los pesos y umbrales del motor de riesgo son supuestos razonables para la prueba, no calibrados con datos reales ([ADR-5](docs/adr/0005-risk-engine-and-versioned-config.md)).
