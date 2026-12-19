# Endpoints disponibles

Base URL de producción: **<https://gannar.vercel.app>**. Todas las respuestas son JSON. Los importes van como **string decimal** con hasta 2 decimales (`"10.50"`) y las cuotas como decimal mayor que 1 (`"1.85"`).

## Páginas

| Ruta                             | Qué es                                                        | Acceso           |
| -------------------------------- | ------------------------------------------------------------- | ---------------- |
| `/`                              | Front del jugador: partidos, cuotas, cupón, saldo y actividad | Público          |
| `/backoffice`                    | Resumen: métricas, jugadores, decisiones                      | Auth0 · OPERATOR |
| `/backoffice/players/{playerId}` | Detalle del jugador: nivel, señales, exposición               | Auth0 · OPERATOR |
| `/backoffice/decisions/{id}`     | Explicación de una decisión de riesgo                         | Auth0 · OPERATOR |
| `/backoffice/rules`              | Editor de reglas e historial de versiones con diff            | Auth0 · OPERATOR |
| `/backoffice/simulator`          | Simulador de actividad                                        | Auth0 · OPERATOR |
| `/backoffice/admin`              | Administración (API key del proveedor)                        | Auth0 · ADMIN    |
| `/auth/login` · `/auth/logout`   | Inicio y cierre de sesión                                     | —                |

## API del proveedor

Autenticación: header `x-api-key: <clave>` o `Authorization: Bearer <clave>`. Sin clave válida → `401 UNAUTHORIZED`.

Todas las operaciones son **idempotentes por `reserveId` + operación**: un reintento con el mismo payload devuelve la respuesta original (header `idempotent-replayed: true`); el mismo `reserveId` con otro payload → `409`. Cada respuesta trae `x-request-id` y `server-timing`.

### `POST /api/provider/reserve`

Decide si acepta la apuesta y, si la acepta, reserva el stake y la exposición.

```json
{
  "reserveId": "R-1001",
  "playerId": "P-1",
  "currency": "USD",
  "stake": "10.00",
  "potentialPayout": "18.50",
  "selections": [{ "eventId": "E-1", "market": "1X2:home", "odds": "1.85", "isLive": false }]
}
```

- `selections`: de 1 a 20, sin repetir `eventId` + `market`.
- `200` con `status: "ACCEPTED"`, o `status: "REJECTED"` con `reasonCode` (p. ej. `INSUFFICIENT_FUNDS`, `MARKET_LIABILITY`) y el límite y el valor observado. En ambos casos se incluye `decisionId`, el nivel y el score de riesgo.

### `POST /api/provider/debit`

Cobra una reserva aceptada (`RESERVED → DEBITED`).

```json
{ "reserveId": "R-1001", "playerId": "P-1", "amount": "10.00" }
```

### `POST /api/provider/settle`

Liquida la apuesta. Se guarda antes de responder y se aplica en segundo plano; si llega antes del `debit`, espera.

```json
{ "reserveId": "R-1001", "playerId": "P-1", "result": "WON", "payout": "18.50" }
```

- `result`: `WON` (exige `payout` > 0 y ≤ `potentialPayout`) o `LOST` (sin `payout`, o `"0"`).
- `202` con `status: "RECEIVED"`.

### `POST /api/provider/cancel`

Anula la apuesta: libera la reserva o reembolsa si ya estaba cobrada. Un `cancel` que llega antes del `reserve` hace que ese `reserve` se rechace después.

```json
{ "reserveId": "R-1001", "playerId": "P-1", "reason": "event void" }
```

### Códigos de estado

| Código | Significado                                                                            |
| ------ | -------------------------------------------------------------------------------------- |
| `200`  | Operación aplicada (en `reserve` también si se rechazó por riesgo: ver `status`)       |
| `202`  | `settle` recibido y persistido                                                         |
| `400`  | JSON inválido o payload que no cumple el schema                                        |
| `401`  | API key ausente o inválida                                                             |
| `409`  | `reserveId` reutilizado con otro payload, o transición inválida (`INVALID_TRANSITION`) |
| `429`  | Demasiadas peticiones en curso para el mismo jugador: reintentar                       |
| `503`  | No disponible temporalmente (no se movió dinero): reintentar según `retry-after`       |

## API del front del jugador (BFF)

Público, sin autenticación (jugadores de demo). Usa los mismos casos de uso que la API del proveedor.

| Método y ruta                              | Descripción                                                               |
| ------------------------------------------ | ------------------------------------------------------------------------- |
| `GET /api/player/players`                  | Lista los jugadores de demo                                               |
| `POST /api/player/players`                 | Crea un jugador de demo. Body opcional: `{ "displayName": "Ana" }`        |
| `GET /api/player/players/{playerId}`       | Saldo y actividad del jugador                                             |
| `GET /api/player/matches?seed={n}`         | Partidos y cuotas generados (la semilla los hace reproducibles)           |
| `POST /api/player/bets`                    | Apuesta: `{ "playerId", "stake", "selections": [...] }` → reserve + debit |
| `POST /api/player/bets/{reserveId}/finish` | Finaliza el partido y liquida la apuesta. Body: `{ "playerId" }`          |

El servidor no confía en el cliente para el precio ni el resultado:

- De cada selección solo usa `eventId` y `market`; la cuota y `isLive` salen de la oferta generada en el servidor. Un evento o mercado que no se ofreció → `400`.
- El resultado de un partido se sortea en el servidor (ponderado por las cuotas) la primera vez que se finaliza una apuesta sobre él, y queda guardado en `demo_event_results`. Desde ese momento el partido está terminado: apostar sobre él → `409`.

## API del back office

Requiere sesión de Auth0 con rol (cookie del navegador). Sin sesión → `401`; con rol insuficiente → `403`.

| Método y ruta                                                | Rol      | Descripción                                                                                      |
| ------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------ |
| `GET /api/admin/me?require={ROLE}`                           | —        | Usuario y rol de la sesión                                                                       |
| `GET /api/admin/metrics`                                     | OPERATOR | Métricas agregadas                                                                               |
| `GET /api/admin/players?cursor=&limit=`                      | OPERATOR | Jugadores con nivel, señales, solicitudes analizadas y exposición (paginado por cursor)          |
| `GET /api/admin/decisions?cursor=&limit=&playerId=&outcome=` | OPERATOR | Decisiones de riesgo; `outcome` = `ACCEPTED` o `REJECTED`                                        |
| `GET /api/admin/decisions/{id}`                              | OPERATOR | Explicación completa de una decisión                                                             |
| `GET /api/admin/rules`                                       | OPERATOR | Configuración de riesgo vigente                                                                  |
| `POST /api/admin/rules`                                      | OPERATOR | Publica una nueva versión: `{ "config": {...}, "reason": "..." }` → `201`, o `400 INVALID_RULES` |
| `GET /api/admin/rules/history?cursor=&limit=`                | OPERATOR | Versiones anteriores con su diff                                                                 |
| `POST /api/admin/simulator/step`                             | OPERATOR | Un paso del simulador: `{ "profile", "seed", "playerId"?, "settle"? }`                           |

## Operación

| Método y ruta                          | Acceso                                       | Descripción                                                                               |
| -------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `GET /api/health`                      | Público                                      | Liveness                                                                                  |
| `GET /api/health?deep=1`               | Público                                      | Base de datos, cola de liquidaciones y reservas vencidas                                  |
| `GET`/`POST /api/internal/worker/tick` | `Authorization: Bearer <WORKER_TICK_SECRET>` | Procesa liquidaciones pendientes y expira reservas (lo llama el cron externo cada minuto) |

## Ejemplo

```bash
curl -X POST https://gannar.vercel.app/api/provider/reserve \
  -H "x-api-key: $PROVIDER_API_KEY" -H "content-type: application/json" \
  -d '{"reserveId":"R-1001","playerId":"P-1","currency":"USD","stake":"10.00","potentialPayout":"18.50","selections":[{"eventId":"E-1","market":"1X2:home","odds":"1.85","isLive":false}]}'
```
