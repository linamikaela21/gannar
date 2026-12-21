# Uso de IA

## 1. Decisiones técnicas y alternativas descartadas

| Decisión                                                   | Alternativa descartada                                                    | Motivo                                                                                                                                                                                                                                                                                               | ADR                                                         |
| ---------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Postgres como única fuente de verdad                       | **Redis** para saldos o exposición                                        | Los shards de exposición (`exposure_shards`) y la cola con `SKIP LOCKED` + leases resuelven concurrencia e idempotencia dentro de una transacción. Redis agrega otra pieza que operar y un `INCR` no es atómico con el `COMMIT` del ledger: una caída entre ambos deja caché y ledger en desacuerdo. | [ADR-1](docs/adr/0001-postgres-single-source-of-truth.md)   |
| Back office con polling cada 2–3 s                         | **WebSockets** / SSE / servicio de realtime                               | Vercel serverless no mantiene conexiones persistentes; `LISTEN/NOTIFY` necesita sesión, incompatible con el pooler de Neon. 2–3 s alcanza para las decisiones de un operador.                                                                                                                        | [ADR-2](docs/adr/0002-backoffice-polling.md)                |
| `settlement_inbox` en Postgres + `after()` + cron externo  | **Cola externa** (SQS, QStash) y **procesos permanentes**                 | Encolar y confirmar no serían atómicos (haría falta un outbox, que vuelve a ser una tabla en Postgres); un worker permanente exige plan pago. `apps/worker` existe y es el mismo código.                                                                                                             | [ADR-3](docs/adr/0003-durable-settlement-without-worker.md) |
| Idempotencia en la misma transacción que el efecto         | Clave en transacción aparte o en Redis; dedup solo por id                 | Sin estado intermedio "en curso"; el hash del payload detecta un id reutilizado con otro importe.                                                                                                                                                                                                    | [ADR-4](docs/adr/0004-transactional-idempotency.md)         |
| Score ponderado + hard limits, config versionada sin TTL   | Modelo de ML, motor de reglas genérico, caché con TTL                     | Sin datos para entrenar ni explicabilidad; un DSL es difícil de validar en 3 días; con TTL una réplica aceptaría con un límite viejo.                                                                                                                                                                | [ADR-5](docs/adr/0005-risk-engine-and-versioned-config.md)  |
| Contadores de exposición fragmentados, orden fijo de locks | Un contador por scope, `SUM` sobre apuestas abiertas, límites aproximados | Un contador serializa todo en `global`; `SUM` necesita `SERIALIZABLE`; aproximar permite superar un límite (eliminatorio).                                                                                                                                                                           | [ADR-6](docs/adr/0006-sharded-exposure-counters.md)         |
| Sin reset de datos de demo                                 | Endpoint de reset para ADMIN                                              | Exigiría desactivar el trigger append-only; el ledger es la prueba de consistencia.                                                                                                                                                                                                                  | [ADR-7](docs/adr/0007-no-demo-reset.md)                     |

## 2. Cómo se usó la IA

Se trabajó con **Claude Code** (agente en VS Code) como par de programación durante todo el proyecto.

- **Planificación:** la IA propuso el plan en [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) (arquitectura, modelo de datos, orden de commits); la autora fijó las decisiones de la tabla "Decisiones confirmadas" (despliegue Vercel + Neon, shards, política por nivel, settle antes de debit, sin reset).
- **Implementación:** código y tests escritos con la IA, siempre con TDD (test rojo → verde → refactor) y `npm run check` en verde antes de cada commit.
- **Documentación:** ADRs, diagramas, README y este archivo, redactados con la IA y revisados por la autora.
- **Video:** la IA solo ayudó a reunir los casos de prueba que se muestran (apuesta aceptada, rechazo con saldo intacto, simulador y explicación del nivel de riesgo en el back office).

### Propuestas aceptadas

- Dinero como `bigint` en centavos en el dominio y `NUMERIC` con `CHECK ≥ 0` en la base.
- Ledger append-only protegido por trigger y verificador `verify:ledger`.
- Idempotencia transaccional con `INSERT … ON CONFLICT DO NOTHING` y hash del payload.
- Inbox de liquidaciones con leases y backoff para soportar resultados fuera de orden y caídas.

### Propuestas corregidas o descartadas

- **Umbrales de nivel de riesgo:** los iniciales (25/50/75) dejaban en HIGH un patrón muy anómalo; se recalibraron a 20/40/60 al escribir los tests del motor (C7).
- **Reset de datos de demo:** estaba en el plan inicial; se descartó (ADR-7).
- **Shards de exposición:** 8 shards por scope resultaron insuficientes para el scope global en las pruebas de carga; se pasó a 64 shards globales y se agregó una cola por jugador en proceso con `429` como backpressure, porque un solo jugador "caliente" podía ocupar todo el pool de conexiones.
- **Errores detectados en la verificación manual / E2E** que la IA no previó y se corrigieron en commits `fix:` (claim de roles de Auth0 perdido en la sesión, mensajes de rechazo poco claros para el jugador, jugador seleccionado perdido al recargar, instalación del monorepo en Vercel).
- **Afirmaciones de rendimiento:** no se publican cifras que no se hayan medido; el README reporta que 1.000 RPS sostenidos no se alcanzaron en local.

## 3. Cómo se verificó lo generado

- **Tests unitarios** del dominio y del motor de riesgo (tabla completa de transiciones de estado).
- **Tests de integración contra Postgres real** (nunca mocks para garantías financieras): peticiones concurrentes con la misma clave, saldo insuficiente bajo concurrencia, cientos de reservas sobre el mismo evento sin deadlocks, worker que cae a mitad de lote sin doble pago.
- **E2E con Playwright** de los flujos del jugador y del back office.
- **Análisis estático obligatorio:** TypeScript strict, ESLint strict-type-checked, Prettier; hooks de git y CI.
- **Pruebas de carga con k6** seguidas de chequeos SQL y `verify:ledger`: 0 saldos negativos, 0 pagos duplicados, exposición dentro de los límites, reintentos con respuesta idéntica.
- **Revisión humana** de cada commit antes del push.

## 4. Reflexión personal

- **Qué me aportó:** la IA agilizó todo el proceso: planificar, programar, testear y documentar. No sentí que perdiera tiempo con ella. El momento más costoso fue un error importante en el que estuvo unos 40 minutos depurando hasta encontrar la causa.
- **Cómo la usé para decidir:** le pedí explícitamente que me preguntara antes de tomar cualquier decisión del proyecto. Ante cada decisión le pedí que me explicara qué pasaría con cada alternativa. Ella recomendaba una opción y la justificaba; la decisión final fue siempre mía.
- **Decisiones que tomé yo:**
  - **Auth0** para manejar usuarios y roles del back office.
  - **Vercel + Neon** para el despliegue, en lugar de AWS: no tenía créditos de AWS. La arquitectura en AWS queda como propuesta en el [diagrama de AWS](docs/diagrams/aws.md) y en [docs/aws-costs.md](docs/aws-costs.md).
  - **Partidos con horario simulado, en contra de la recomendación de la IA:** en la demo, un partido terminaba cuando un jugador tocaba "Finalizar partido", y "en vivo" era solo una etiqueta. La IA recomendó dejarlo así y documentarlo, porque la consigna no pide simular fútbol. Decidí cambiarlo porque no se parece a la realidad, donde el partido tiene horario y termina para todos. También decidí que los límites más estrictos en vivo estuvieran en el motor de riesgo (un factor versionado y editable) y no solo en la demo. Lo implementé después de los arreglos de seguridad, el diagrama de AWS y la prueba de 20.000 resultados por minuto; el detalle está en el [plan](IMPLEMENTATION_PLAN.md#corrección-partidos-con-horario-simulado).
  - **Mobile first y auditoría con Lighthouse, por iniciativa propia:** la IA no los recomendó y el plan original no los contemplaba (la interfaz se diseñó primero para escritorio). Los pedí yo al probar la app en el celular: el aviso de "Apuesta aceptada" quedaba fuera de la pantalla y la actividad desbordaba hacia los costados.
  - **Simplicidad como criterio general:** le pedí que la solución fuera lo más simple posible mientras cumpliera la consigna.
