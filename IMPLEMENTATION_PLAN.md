# IMPLEMENTATION_PLAN — GANNAR

> Estado vivo. Leyenda: `[ ]` pendiente · `[~]` en curso · `[x]` hecho y verificado.
>
> **Avance:** C1 [x] · C2 [x] · C3 [x] · C4 [x] · C5 [x] · C6 [x] · C7 [x] · C8 [x] · C9 [x] · C10 [x] · C11 [x] · C12 [x] · C13 [x] · C14 [x] · C15 [x] · C16 [x] · C17 [x] · C18 [x] · C19 [x] · C20 [x] · C21 [x] · C22 [x] · C23 [x]

## Context

Prueba técnica de GANNAR (Senior Fullstack, 3 días calendario, desde 2026-12-18). Hoy un proveedor llama a la billetera y se acepta toda apuesta con saldo. Hay que construir un servicio que decida en tiempo real si acepta una apuesta (riesgo + límites), mantenga los saldos consistentes bajo 1.000 RPS, reintentos, resultados fuera de orden y caídas, y que un operador ajuste reglas sin deploy. Entregables: URL HTTPS (front del jugador + back office), repo público con historial de commits, 2 diagramas, README, prueba de carga con resultados reales, AI.md y video.

**Condición eliminatoria:** cobro duplicado, saldo negativo o regla de riesgo incumplida en el tráfico de revisión. Prioridad: corrección financiera > riesgo > rendimiento medido > UI.

Estado actual: directorio `c:\Users\mikae\Desktop\Lali_Code\gannar` vacío, sin git. Node 25.2.1 / npm 10.9 (sin pnpm). Docker 29 activo. Sin k6, psql, gh, Railway CLI.

## Decisiones confirmadas con la autora

| Tema                  | Decisión                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Marca                 | Fuente oficial: PDF del enunciado (fondo navy ~#0F1629, superficies ~#1B2140, cabecera de tabla ~#2D3A63, acento celeste ~#4FA8E8, texto gris ~#B8BCC8, **Montserrat**, logo script "Gannar" blanco) + https://gannar.com (Next.js; assets en `/assets/brand/*`). **Decidido (C14): manda el sitio gannar.com** — tokens, Montserrat y logo se toman de su CSS/SVG; el PDF queda solo como referencia. |
| Settle antes de debit | Se persiste en inbox, responde `202 pending`; se aplica cuando la apuesta llega a DEBITED. Si la reserva expira, el settle queda `DISCARDED` con motivo (nunca se pierde).                                                                                                                                                                                                                             |
| Exposición            | `liability = potentialPayout − stake`. En combinadas se imputa completa a cada evento y mercado.                                                                                                                                                                                                                                                                                                       |
| Política por nivel    | Límites reducidos: HIGH × 0,5 y CRITICAL × 0,1 sobre topes de stake y liability. Factor 0 = rechazo total (configurable).                                                                                                                                                                                                                                                                              |
| Hot rows              | Contadores de exposición **fragmentados** (8 shards por scope; nunca se excede el límite, puede rechazar de más cerca del tope).                                                                                                                                                                                                                                                                       |
| Reservas huérfanas    | Expiran a los 10 min (configurable) liberando fondos y exposición.                                                                                                                                                                                                                                                                                                                                     |
| Despliegue            | **Vercel Hobby + Neon Free** (sin tarjeta). Carga sostenida 1.000 RPS medida **en local** con Docker; corrida corta y controlada (~60 s) contra producción. Resultados separados.                                                                                                                                                                                                                      |
| Cuentas               | GitHub y Auth0 disponibles (la autora crea el repo / tenant; credenciales solo en env vars).                                                                                                                                                                                                                                                                                                           |
| Reset demo            | **Decidido (C21): no hay reset.** El ledger es append-only y es la prueba de consistencia; para una demo limpia se crean jugadores nuevos desde el front. Se documenta en un ADR (C23).                                                                                                                                                                                                                |
| UI mobile first       | **Decidido (corrección 7):** la base del CSS es un teléfono de 360 px y `@media (min-width: 52rem)` agrega el escritorio. Áreas táctiles ≥ 44 px, inputs ≥ 16 px. Front del jugador y back office.                                                                                                                                                                                                     |
| Accesibilidad         | WCAG 2.1 AA verificado con axe (`@axe-core/playwright`) en las specs mobile. El gris de marca `#7d7e97` no llega a 4,5:1 sobre las superficies: el texto secundario usa `--g-text-soft` `#a3a5bd`.                                                                                                                                                                                                     |
| Lighthouse            | Modo móvil: Performance ≥ 90, Accessibility ≥ 95, Best Practices ≥ 95, SEO ≥ 95 en `/`. Se mide en local y en producción; los reportes quedan en `docs/lighthouse/`.                                                                                                                                                                                                                                   |
| Front sin login       | El front del jugador es **anónimo a propósito**: cada navegador crea sus jugadores de demo y los guarda en una cookie HMAC httpOnly; la API solo actúa sobre esos jugadores y hay rate limit por IP. El login (Auth0) es solo para el back office.                                                                                                                                                     |
| Commits               | **~25 (24–27)**. Formato `tipo: short description in english` (p. ej. `feat: add sharded exposure limits`), minúsculas, sin punto final, ≤ 72 caracteres. **Máximo 20 archivos por commit** (se verifica con `git diff --cached --name-only \| wc -l` antes de commitear; si excede, se divide).                                                                                                       |

## Arquitectura

```
gannar/  (npm workspaces — sin Nx/Turborepo)
├─ apps/web/        Next.js 16 App Router (front jugador, back office, simulador UI, API)
│   app/(player)/ · app/backoffice/ · app/api/provider/{reserve,debit,settle,cancel}
│   app/api/player/* (BFF) · app/api/admin/* · app/api/internal/worker/tick · app/api/health
├─ apps/worker/     Proceso Node independiente (loop) — reutiliza packages/db/jobs
├─ packages/core/   Dominio puro: Money(bigint centavos), máquina de estados, motor de riesgo, schemas zod
├─ packages/db/     pg Pool, migraciones SQL + runner propio, repositorios, casos de uso transaccionales, jobs
├─ load/k6/ · e2e/ (Playwright) · docs/{adr,diagrams} · docker-compose.yml (pg + 2 web + LB + worker)
```

Capas: dominio (`core`, sin I/O) → aplicación (`db/src/usecases`) → infraestructura → route handlers delgados → React.

**Worker en Vercel (sin procesos permanentes):** el mismo `processSettlementBatch()/expireReservations()` corre (a) como proceso en `apps/worker` (local, Docker, k6), (b) en producción vía `after()` tras cada settle y (c) cron externo gratuito (cron-job.org, 1/min) contra `/api/internal/worker/tick` (secreto en header). Documentado honestamente en ADR-3.

**Neon:** connection string _pooled_ (PgBouncer, modo transacción) para Vercel → sin locks de sesión/advisory, solo `SET LOCAL`, queries sin nombre. Directa solo para migraciones. Vercel `iad1` + Neon `us-east-1`.

### Modelo de datos

- `players` — `available`, `reserved` `NUMERIC(18,2) CHECK ≥ 0`; contadores de comportamiento (ventana de frecuencia, EWMA de stake, `requests_analyzed`, liability abierta) actualizados bajo lock → sin escaneos.
- `bets` — `reserve_id PK`, estado, selections JSONB, liability, shards tomados.
- `ledger_entries` — append-only (trigger bloquea UPDATE/DELETE/TRUNCATE); `idempotency_key UNIQUE`; saldos resultantes.
- `idempotency_keys` — `key PK` (`reserve:{id}` …), operación, `payload_hash`, status, response, http_status, timestamps.
- `exposure_shards(scope, scope_key, shard, used, cap)` — scopes: player, event, market (`eventId|market`), global.
- `risk_config_versions` (append-only = historial; `changed_by`, `reason`, diff) + `risk_config_current(version)`.
- `risk_decisions` — outcome, reason_code, score, level, signals, limits evaluados, exposición, `config_version` + snapshot, timings por fase, latencia.
- `settlement_inbox` — `reserve_id UNIQUE`, status (PENDING/WAITING_DEBIT/PROCESSING/DONE/FAILED/DISCARDED), attempts, `next_attempt_at`, `lease_until`, last_error.
- `cancel_tombstones` — cancel recibido antes del reserve → reserve posterior rechazado.

### Máquina de estados

`(none) →reserve ok→ RESERVED →debit→ DEBITED →settle→ SETTLED_WON|SETTLED_LOST`; `(none) →reserve rechazado→ REJECTED`; `RESERVED →cancel/expire→ CANCELLED`; `DEBITED →cancel→ CANCELLED (refund)`. Resto → `409 INVALID_TRANSITION`.

### Movimientos

reserve ok: available −stake, reserved +stake (`RESERVE`) · debit: reserved −stake (`DEBIT`) · cancel RESERVED: `RESERVE_RELEASE` · cancel DEBITED: available +stake (`REFUND`) · settle ganado: available +payout (`PAYOUT`, valida `payout ≤ potentialPayout`) · perdido: `SETTLE_LOSS` 0. Exposición se suma en reserve y se libera en settle/cancel/expire sobre los mismos shards.

### Flujo `reserve` (una transacción)

1. zod + `payloadHash` (JSON canónico). 2. `INSERT idempotency_keys … ON CONFLICT DO NOTHING` (la concurrente con misma clave espera el índice único y luego lee la respuesta; hash distinto → 409). 3. Versión de config vigente (caché por número de versión, nunca por TTL). 4. `players FOR UPDATE`. 5. Señales + score + hard limits de jugador (puro, `core`). 6. Shards en orden fijo jugador → eventos ordenados → mercados ordenados → global; un shard por scope (`SKIP LOCKED` con cupo, si no espera el preferido = hash(playerId)); `lock_timeout` de seguridad. 7. Aceptado: saldos + bet + ledger + decisión + respuesta. Rechazado: `ROLLBACK TO SAVEPOINT` de exposición, bet REJECTED + decisión + respuesta (saldo intacto). 8. Timings por fase → decisión + log JSON.

### Motor de riesgo (ADR-5; parámetros = supuestos de la prueba, no reglas reales)

Score 0–100 = Σ peso × señal∈[0,1]: exposición jugador 25 · frecuencia (apuestas/min) 15 · salto de monto (stake/EWMA) 15 · potential payout 15 · concentración en evento 10 · share live 10 · utilización global 10. Niveles LOW<20≤MEDIUM<40≤HIGH<60≤CRITICAL (recalibrado en C7: con 25/50/75 un patrón muy anómalo con exposición alta quedaba en HIGH). Hard limits siempre: saldo, stake mín/máx, payout máx, cuota máx, liability jugador/evento/mercado/global, factor por nivel. Cada rechazo: `reasonCode`, límite, valor observado.

### Auth

Back office: `@auth0/nextjs-auth0` v4; roles por custom claim (Auth0 Action). OPERATOR: ver, editar reglas, simulador. ADMIN: + rotar API key del proveedor (sin reset de datos demo: el ledger no se reescribe). Proveedor: API key en header, guardada como SHA-256 (env/DB), comparación en tiempo constante. E2E: `AUTH_MODE=test` que se niega a arrancar si `VERCEL_ENV=production`.

### Front / Back office / Simulador

- Front: jugador simulado seleccionable; partido + cuotas generadas por API (semilla por recarga); cupón; BFF llama a los **mismos** casos de uso (reserve → debit; settle al "finalizar partido"); saldo y actividad.
- Back office: polling 2–3 s (ADR-2), paginación por cursor, jugadores (nivel, señales, solicitudes analizadas, exposición), decisiones con explicación, editor de reglas (versión + motivo), historial con diff, métricas.
- Simulador UI: perfiles (casual, high-roller, ráfaga, cazador de cuotas, live, alta exposición) y liquidación masiva; ticks impulsados desde el navegador (`/api/admin/simulator/step`) para respetar límites serverless. CLI `npm run simulate` contra la API HTTP. k6 queda separado.

## Calidad: análisis estático, tests y TDD

**Análisis estático (obligatorio local + CI, nunca se desactiva para pasar):**

- **ESLint** (flat config): `typescript-eslint` _strict-type-checked_, `eslint-config-next`, `react-hooks`, `no-floating-promises`, `no-explicit-any`, `no-empty` (sin catch vacíos). `eslint-config-prettier` para no chocar con formato.
- **Prettier**: `npm run format:check` en CI; `npm run format` local.
- **TypeScript**: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`; `npm run typecheck` (`tsc -b --noEmit`) en todos los workspaces.
- **Hooks git** (husky + lint-staged, justificado: evita commits que rompen controles): pre-commit → eslint --fix + prettier en archivos staged; pre-push → typecheck + tests unitarios.
- Script agregador `npm run check` = format:check + lint + typecheck + test:unit + test:int.

**Pirámide de tests:**

- **Unit (Vitest)** — `core`: money, estados, schemas, motor de riesgo, límites. Sin I/O.
- **Integración (Vitest + Postgres real en Docker)** — `db`: transacciones, ledger, idempotencia, locks, concurrencia (`Promise.all` de N conexiones reales), reintentos, inbox, recuperación del worker. Esquema aislado por archivo de test. Sin SQLite ni mocks para garantías financieras.
- **E2E (Playwright)** — contra `next build && next start` + Postgres de test, `AUTH_MODE=test`. Specs:
  - `player-bet.spec.ts` partidos/cuotas, cupón, apuesta aceptada, débito, saldo y actividad.
  - `player-reject.spec.ts` apuesta rechazada con motivo + saldo intacto.
  - `player-settle.spec.ts` finalizar partido → liquidación → saldo actualizado + historial.
  - `backoffice-access.spec.ts` sin sesión → login; rol OPERATOR vs ADMIN.
  - `backoffice-players.spec.ts` nivel, señales, solicitudes analizadas, explicación de una decisión.
  - `backoffice-rules.spec.ts` editar límite → nueva versión en historial → siguiente apuesta lo respeta.
  - `simulator.spec.ts` correr escenario → actividad visible en back office.
  - Proyecto `mobile` (Pixel 7) para `*-mobile.spec.ts`: `player-mobile.spec.ts` (sin scroll lateral a 360 px, barra superior, barra de cupón, toast, rechazo que se cierra, axe sin violaciones, `/` sin login y `/backoffice` con login) y `backoffice-mobile.spec.ts`.
- **Carga (k6)** — separada, manual/workflow aparte.

**TDD aplicado a cada tarea:** 1) escribir test (unit / integración / **spec Playwright para tareas de UI**) 2) ejecutarlo y ver que falla por la razón esperada 3) implementación mínima 4) verde 5) refactor 6) `npm run check` (+ `test:e2e` si toca UI) 7) verificar ≤ 20 archivos staged 8) commit `tipo: short english description`. Los commits nunca contienen tests rojos ni código que no compila (por eso test e implementación van en el mismo commit; el rojo se registra en la descripción del commit/PR plan).

## Tareas = commits (1 tarea validada → 1 commit, ≤ 20 archivos)

TDD dentro de cada tarea (test rojo → verde → refactor → `npm run check`); el commit solo se hace con todo en verde.

| #                                    | Commit                                             | Contenido                                                                                                                             | Tests escritos primero                                               |
| ------------------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| **Día 1 — base y núcleo financiero** |                                                    |                                                                                                                                       |                                                                      |
| C1                                   | `chore: initialize monorepo with quality tooling`  | workspaces, TS strict, ESLint, Prettier, husky/lint-staged, Vitest, docker-compose Postgres, `.env.example`, `IMPLEMENTATION_PLAN.md` | smoke vitest; `npm run check` verde                                  |
| C2                                   | `test: add playwright setup and next app skeleton` | app Next mínima, `playwright.config.ts`, spec smoke                                                                                   | spec smoke rojo→verde                                                |
| C3                                   | `feat: add money, bet states and request schemas`  | `core/money`, `core/bet-state`, `core/schemas`                                                                                        | unit (tabla completa de transiciones)                                |
| C4                                   | `feat: add database schema and immutable ledger`   | runner de migraciones, tablas, CHECKs, trigger append-only                                                                            | int: saldo<0 y UPDATE/DELETE ledger rechazados                       |
| C5                                   | `feat: add idempotent reserve with balance checks` | idempotency keys + reserve solo-saldo                                                                                                 | int: 50 concurrentes misma clave; 100 concurrentes con saldo para 10 |
| C6                                   | `feat: add debit, cancel and ledger verifier`      | debit, cancel, tombstones, `verify:ledger`                                                                                            | int: reintentos, transiciones inválidas, invariantes                 |
| **Día 1–2 — riesgo y durabilidad**   |                                                    |                                                                                                                                       |                                                                      |
| C7                                   | `feat: add risk scoring engine`                    | señales, score, niveles, factores por nivel                                                                                           | unit (LOW rechazado por límite, HIGH aceptado dentro de límites)     |
| C8                                   | `feat: add sharded exposure hard limits`           | shards + hard limits en reserve                                                                                                       | int: 500 concurrentes mismo evento, sin deadlocks                    |
| C9                                   | `feat: add versioned risk config and decisions`    | config versionada, historial, decisiones explicables + timings                                                                        | int: bajar límite aplica a la siguiente reserve                      |
| C10                                  | `feat: add durable settlement inbox`               | settle persistido antes del ACK, espera de debit                                                                                      | int: settle antes de debit, idempotencia                             |
| C11                                  | `feat: add worker with leases and expiry`          | `SKIP LOCKED`, leases, backoff, FAILED, expiraciones, `apps/worker`                                                                   | int: kill a mitad de lote sin doble pago; 20k settles                |
| **Día 2 — API y UI**                 |                                                    |                                                                                                                                       |                                                                      |
| C12                                  | `feat: add provider api with api key auth`         | 4 route handlers + API key hasheada                                                                                                   | int HTTP                                                             |
| C13                                  | `feat: add auth0 back office login with roles`     | Auth0, guards OPERATOR/ADMIN                                                                                                          | `backoffice-access.spec`                                             |
| C14                                  | `feat: add gannar design system components`        | tokens, Montserrat, logo, componentes base                                                                                            | render tests                                                         |
| C15                                  | `feat: add player betting front`                   | partidos/cuotas, cupón, saldo, actividad, settle                                                                                      | `player-bet`, `player-reject`, `player-settle` specs                 |
| C16                                  | `feat: add back office players and decisions`      | jugadores, señales, explicación, métricas, polling                                                                                    | `backoffice-players.spec`                                            |
| C17                                  | `feat: add risk rules editor and history`          | editor de reglas, historial con diff                                                                                                  | `backoffice-rules.spec`                                              |
| C18                                  | `feat: add activity simulator`                     | simulador UI + CLI                                                                                                                    | `simulator.spec`                                                     |
| **Día 3 — operación, carga, docs**   |                                                    |                                                                                                                                       |                                                                      |
| C19                                  | `feat: add structured logs and health checks`      | logs JSON, `/api/health`                                                                                                              | int                                                                  |
| C20                                  | `ci: add quality pipeline and load test workflow`  | format, lint, typecheck, unit, int, E2E, build + k6 manual                                                                            | CI verde                                                             |
| C21                                  | `feat: add vercel deployment and worker tick`      | tick endpoint, config Vercel/Neon (sin reset demo: ver decisión)                                                                      | int                                                                  |
| C22                                  | `test: add k6 load scenarios and results`          | scripts k6 + resultados reales (local y prod)                                                                                         | —                                                                    |
| C23                                  | `docs: add adrs and architecture diagrams`         | ADR-1…7, 2 diagramas Mermaid                                                                                                          | —                                                                    |
| C24                                  | `docs: add readme, aws costs and ai usage`         | README, costos AWS, AI.md, guion del video                                                                                            | —                                                                    |
| —                                    | `fix: …`                                           | solo si la carga/E2E revelan defectos                                                                                                 | 0–3                                                                  |
|                                      | **Total**                                          |                                                                                                                                       | **≈ 25 (24–27)**                                                     |

Detalle de criterios clave:

- T7/T11: tras la corrida concurrente, `verify:ledger` sin violaciones; ningún scope supera su límite.
- T15: matar el proceso con un lease tomado → otro lo retoma al vencer el lease; ningún `PAYOUT` duplicado.
- T26: local con compose (2 web + LB + worker), 1.000 RPS reserve, mismo jugador, reintentos/duplicados, exposición por evento, 20k settles/min, `docker kill` de una web y del worker durante la carga; prod: corrida corta ~60 s. Solo resultados reales.

### Contenido de AI.md (C24)

AI.md debe documentar explícitamente:

1. **Decisiones técnicas y alternativas descartadas, con su motivo**, enlazando el ADR correspondiente. Como mínimo:
   - **Sin Redis:** la exposición con shards en Postgres (`exposure_shards`) y la cola durable con `SKIP LOCKED` + leases cubren la concurrencia y la idempotencia con una sola fuente de verdad transaccional; Redis agregaría otra pieza que operar y un riesgo de inconsistencia entre caché y ledger.
   - **Sin WebSockets:** Vercel serverless no mantiene conexiones persistentes; el back office usa polling cada 2–3 s (ADR-2), que alcanza para el caso de uso.
   - **Sin cola externa ni procesos permanentes:** `settlement_inbox` en Postgres + `after()` + cron externo (ADR-3).
   - Resto de decisiones relevantes (motor de riesgo ADR-5, config versionada, etc.).
2. **Uso de IA:** en qué partes se usó, qué propuestas se aceptaron, cuáles se corrigieron o descartaron y por qué.
3. **Verificación:** cómo se validó lo generado (tests unit/int/E2E, k6, `verify:ledger`).

Al salir de plan mode: guardar en memoria la preferencia de commits (formato `tipo: short english description`, ≤ 20 archivos, pocos commits).

## Correcciones posteriores a la code review

La auditoría de código ([docs/CODE_REVIEW_REPORT.md](docs/CODE_REVIEW_REPORT.md), sobre el commit `82a78bc`) dejó correcciones pendientes. Orden acordado con la autora:

| #   | Corrección                                                                                          | Origen                | Estado                                               |
| --- | --------------------------------------------------------------------------------------------------- | --------------------- | ---------------------------------------------------- |
| 1   | Cuotas tomadas de la oferta del servidor y resultado del partido sorteado y guardado en el servidor | C-1                   | Hecho (`0210d2b`)                                    |
| 2   | Reflexión personal en AI.md                                                                         | H-4                   | Hecho (`5441465`)                                    |
| 3   | Aislamiento de jugadores de la demo (sesión firmada) y rate limiting                                | H-2                   | Hecho                                                |
| 4   | Diagrama de la arquitectura en AWS                                                                  | H-3                   | Hecho ([docs/diagrams/aws.md](docs/diagrams/aws.md)) |
| 5   | Prueba de 20.000 resultados por minuto de punta a punta y p99 en todos los reportes                 | H-5                   | Hecho                                                |
| 6   | **Partidos con horario simulado** (ver abajo)                                                       | Decisión de la autora | Hecho                                                |
| 7   | **Mobile first, accesibilidad, SEO y Lighthouse** (ver abajo)                                       | Decisión de la autora | Hecho                                                |

### Corrección: partidos con horario simulado

Antes un partido de la demo terminaba cuando un jugador tocaba "Finalizar partido", y ese clic lo cerraba para todos; "en vivo" era solo una etiqueta (`isLive`) que sumaba puntos al score. No se parecía a la realidad, donde el partido tiene horario y termina para todos cuando pasa el tiempo.

La IA recomendó dejarlo como estaba y documentarlo. La autora decidió hacer el cambio, y también que "en vivo" tuviera límites más estrictos dentro del motor de riesgo (no solo en la demo). Quedó así:

- **Calendario:** tabla `demo_matches` (migración 004). Empieza un partido nuevo cada minuto, se ofrece 5 minutos antes y dura 3 minutos en vivo. Las filas se crean a pedido para los próximos inicios, con el mismo contenido desde cualquier instancia (equipos y cuotas salen del número de turno; `ON CONFLICT DO NOTHING`).
- **Estado según la hora del servidor:** por empezar (solo mercados previos, `1X2:HOME`…), en vivo (solo mercados en vivo, `LIVE:1X2:HOME`…, con más margen) y terminado (ninguno). Un mercado previo después del inicio, uno en vivo antes del inicio o cualquiera después del final → `409`.
- **Límites en vivo:** nuevo `liveFactorBps` en la configuración de riesgo (50 % por defecto, editable en el back office, versionado). Si la apuesta tiene alguna selección en vivo, los topes de monto, pago y liability del jugador se multiplican por ese factor, además del factor del nivel; con 0 se rechazan las apuestas en vivo (`LIVE_BLOCKED`). Las versiones guardadas antes toman el valor por defecto.
- **Liquidación automática:** en cada tick del worker (proceso permanente o cron de producción), `settleDemoMatches` sortea una sola vez el resultado de cada partido terminado (`FOR UPDATE SKIP LOCKED`) y manda cada apuesta abierta de la demo por `settle`, que es idempotente; el pago lo hace el mismo worker. Una combinada espera a que terminen todos sus partidos. La consulta de partidos del front dispara el worker con `after()` apenas un partido termina. Las apuestas que quedaron abiertas sobre los partidos viejos (`ev-…`) se liquidan contra `demo_event_results`.
- **Front:** cuenta regresiva por partido, solo los mercados abiertos, el cupón descarta lo que cerró y se refresca solo; sin botón "Finalizar partido". El simulador del back office apuesta sobre los partidos abiertos y ya no liquida a mano.
- **TDD:** estado y ventanas de apuesta (unit, `demo-schedule.test.ts`); factor en vivo (unit, `engine.test.ts`); calendario, liquidación una sola vez, combinadas, partidos viejos y tick del worker (int, `demo-matches.int.test.ts`); rechazos por hora y listado (int, `player-bff.int.test.ts`, `player-handler.int.test.ts`); E2E con un calendario corto (`DEMO_SLOT_SEC`, `DEMO_LEAD_SEC`, `DEMO_LIVE_SEC`) donde la apuesta se liquida sola.

### Corrección: mobile first, accesibilidad, SEO y Lighthouse

El plan nunca pidió que la app fuera mobile first y en el teléfono se notaba: la barra superior se rompía, la tabla de actividad desbordaba hacia los costados y "Apuesta aceptada" aparecía debajo del botón Apostar, que en el celular queda después de toda la lista de partidos. Además ese mensaje no se iba nunca.

- **Front del jugador (hecho):** CSS mobile first; barra superior en dos renglones; cuotas en una grilla de 3 de 44 px; **barra de cupón fija** abajo ("Cupón (n) · Gana USD x · Ver cupón"); el resultado es un **toast fijo** sobre esa barra: una apuesta aceptada se cierra sola a los 4 s, un rechazo queda hasta cerrarlo con ✕ porque explica el motivo, y una cuota nueva limpia el aviso; la actividad se ve como tarjetas en el teléfono; los partidos reservan alto mientras cargan (CLS).
- **Accesibilidad (hecho):** axe encontró contraste insuficiente en todo el texto secundario; se agregó `--g-text-soft`.
- **Back office (hecho):** botón "Menú" en el teléfono (`aria-expanded`; desde 52rem los links van en la barra), métricas en 2 columnas, detalles con la etiqueta sobre el valor y cada tabla dentro de `TableScroll` (región enfocable con nombre, se desplaza dentro de la tarjeta). La causa de fondo del desborde era la grilla `.g-stack`: un ítem de grid no se achica por debajo de su contenido, así que una tabla ancha agrandaba toda la página; se fijó `minmax(0, 1fr)`. `backoffice-mobile.spec.ts` recorre las 6 pantallas a 360 px con axe.
- **SEO (hecho):** `robots.txt` y `sitemap.xml` (desde `site.ts`, con su test unitario), `icon.svg`, imagen Open Graph generada con `next/og`, canónica, descripción con "apuestas deportivas" y `noindex` en back office y login. `seo.spec.ts` lo verifica. Se descartó el ícono para iOS (`apple-icon`) para no pasar de 20 archivos en el commit.
- **Lighthouse (hecho):** `@lhci/cli` con umbrales (`npm run lighthouse`). Local en modo móvil: 98 / 100 / 100 / 100. Producción antes del commit: 99 / 100 / 96 / 100, con una corrida en 87 por un salto de diseño (CLS 0,21) del cupón al llegar los partidos, corregido reservando una pantalla completa. Reportes medianos en `docs/lighthouse/` y tabla en el README.
- **TDD:** las specs mobile y el test del `Alert` con ✕ se vieron fallar antes de implementar (5 de 7 rojas por la barra de cupón; axe rojo por contraste).

## Archivos críticos

`packages/core/src/{money,bet-state,risk/engine,schemas}.ts` · `packages/db/migrations/*.sql` · `packages/db/src/usecases/{reserve,debit,settle,cancel}.ts` · `packages/db/src/exposure.ts` · `packages/db/src/jobs/{settlements,expirations}.ts` · `apps/web/app/api/provider/*/route.ts` · `apps/worker/src/main.ts` · `load/k6/*.js`

## Verificación

- `npm run check` (prettier --check, eslint, tsc, unit, integración contra Postgres real en Docker) antes de cada commit; CI lo repite en cada push.
- `npm run test:e2e` (proyectos `chromium` y `mobile`, specs listadas en "Calidad").
- `npm run lighthouse` (modo móvil, con umbrales) y la URL de producción.
- `docker compose up` + `k6` (imagen `grafana/k6`): p50/p95/p99, RPS, errores; al final `npm run verify:ledger` (saldos ≥ 0, sin movimientos duplicados, límites de exposición respetados, ledger cuadra).
- En producción: smoke test, flujo manual en front/back office, k6 corto y `verify:ledger` contra Neon.

## Bloqueos externos

Crear repo GitHub público (o instalar `gh`), tenant Auth0 (domain, client id/secret, audience, Action de roles), cuentas Vercel/Neon/cron-job.org, grabación del video.
