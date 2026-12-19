# GANNAR — servicio de decisión de apuestas

Servicio que decide en tiempo real si acepta una apuesta (riesgo + límites) y mantiene los saldos consistentes, con front del jugador y back office.

> README en construcción: arquitectura, ADRs, pruebas de carga y uso de IA se agregan al final del plan (ver [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md)).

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
   | `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET`, `AUTH0_SECRET` | los de tu tenant Auth0                  |
   | `APP_BASE_URL`                                                           | `https://<tu-proyecto>.vercel.app`      |

   No definas `AUTH_MODE` en producción (la app se niega a arrancar con `AUTH_MODE=test`).

5. **Auth0**: agrega `https://<tu-proyecto>.vercel.app/auth/callback` a _Allowed Callback URLs_ y la URL base a _Allowed Logout URLs_.
6. **Worker** (Vercel no mantiene procesos): en [cron-job.org](https://cron-job.org) crea un job cada 1 minuto a `POST https://<tu-proyecto>.vercel.app/api/internal/worker/tick` con el header `Authorization: Bearer <WORKER_TICK_SECRET>`. Además, cada settle/debit se procesa en el momento con `after()`; el cron es el respaldo durable.
7. **Comprobar**: `https://<tu-proyecto>.vercel.app/api/health?deep=1` debe responder `"status":"ok"`.
8. **Prueba de carga** (opcional): guarda la clave en texto plano como secret `PROVIDER_API_KEY` del repo (_Settings → Secrets and variables → Actions_) y lanza _Actions → Load test_.
