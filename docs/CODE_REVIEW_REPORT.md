# GANNAR — Code Review & Assessment Audit

- **Audited commit:** `82a78bc` (`main`), 2026-12-19
- **Scope:** every tracked source file under `apps/`, `packages/`, `load/`, `scripts/`, `e2e/`, the migration, CI, Docker, and all docs.
- **Method:** static review of the full execution path (HTTP route → handler → use case → SQL), plus the checks that were safe to run.

| Check run during the audit                                                                  | Result                                                                     |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `npm run typecheck`                                                                         | exit 0                                                                     |
| `npm run lint` (`--max-warnings=0`)                                                         | exit 0                                                                     |
| `npm run test:unit`                                                                         | 18 files, **225/225 passed**                                               |
| `vitest --project int` against local Postgres 16 (Docker), isolated schema per file         | 17 files, **117/117 passed** (43.6 s)                                      |
| `GET https://gannar.vercel.app/`                                                            | 200 over HTTPS (0.50 s)                                                    |
| `GET https://gannar.vercel.app/api/health?deep=1`                                           | 200, `status: ok`: 0 pending, 0 failed settlements, 0 overdue reservations |
| `POST /api/provider/reserve` without key · `GET /api/admin/rules` without session           | 401 · 401                                                                  |
| Offline proof of concept for finding C-1 (pure `@gannar/core` functions, no DB, no network) | reproduced (see C-1)                                                       |

**Not run, on purpose:** E2E tests (they need a built app and browsers), load tests, and any write against production. Every performance number below comes from the committed `load/results/` files. None were re-measured.

---

## 1. Executive summary

| Item            | Assessment                                                                                                                              |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Overall status  | Financially sound core with strong tests. Main gaps: performance target, demo-surface security, two missing or unfinished deliverables. |
| Estimated score | **67 / 100** (pass mark 70)                                                                                                             |
| Readiness       | **READY AFTER CRITICAL FIXES**. Most score-moving fixes are small (S/M); the performance gap is not.                                    |
| Findings        | **1 CRITICAL · 5 HIGH · 7 MEDIUM · 7 LOW**                                                                                              |

**What is genuinely strong (verified, not taken from the docs):**

- **Money integrity.** Every money operation is one PostgreSQL transaction. Money is `NUMERIC(18,2)` with `CHECK (>= 0)` in the database and `bigint` cents in TypeScript; floats never touch balances. The ledger is append-only, enforced by a trigger, and carries a `UNIQUE` idempotency key per movement. An independent auditor (`verifyLedger`) recomputes every wallet from the ledger.
- **Concurrency.**
  - A per-player row lock (`SELECT … FOR UPDATE`) serialises all wallet decisions for that player.
  - House exposure (event, market, global) is claimed atomically on sharded counters with a fixed lock order. Tests show no deadlocks and no overshoot under 500 concurrent bets.
- **Idempotency.** The idempotency key is written in the same transaction as the effect and checked against a payload hash. Concurrent duplicates block on the unique index, then replay the stored answer.
- **Settlements.**
  - Results are persisted before the `202` acknowledgement.
  - Out-of-order results wait in `WAITING_DEBIT`.
  - A lease plus `SKIP LOCKED` worker re-checks status under lock, so a result can never pay twice.
- **Traceability.**
  - Each decision stores its signals, limits, exposure, timings and `config_version`.
  - Config versions cannot be changed after insert, so the exact rules behind any past decision can be reconstructed.

**What will cost points or could fail the assessment:**

1. **C-1: the public player demo can be made to pay out on demand.**
   - Odds, `eventId` and `market` come from the client.
   - The "match result" is a public, deterministic hash of the `eventId`.
   - Anyone can trigger settlement, without authentication.
   - A 20.00 stake at odds 499 passes every limit and pays 9,980.00. Fresh players with 1,000.00 each can be created without limit.
2. **H-1: the 1,000 RPS / p99 < 300 ms target is not demonstrated.**
   - Best local run: ~246 req/s at p95 2.2 s.
   - Local run at a 1,000 RPS target: 140 req/s achieved, p95 32 s, 51,197 dropped iterations.
   - Production: 50 RPS at p95 248 ms; p99 was not exported.
   - **Update after the review (staged production run, 60 s per step):** 100 RPS p95 283 ms / p99 393 ms; 200 RPS p95 256 ms / p99 334 ms (a first attempt at 200 saturated); 300 RPS saturated (72 % `503`). Ceiling ~200 RPS on Neon Free (2 CU). `verify:ledger` ok afterwards. **The 1,000 RPS target was not reached for the demo.**
   - The README admits all of this honestly.
3. **H-2: player endpoints have no authentication and no rate limiting.** Anyone can list every player with balances, read any player's history, and bet or settle as any player.
4. **H-3: no AWS production architecture diagram.** `docs/aws-costs.md` describes the architecture in prose only.
5. **H-4: `AI.md` opens with "this document must be reviewed and completed by the author".** The evaluator will read it as unfinished.
6. **H-5: the 20,000 results/minute requirement is not verified end-to-end.**
   - `load/k6/settle-burst.js` has never been run (no result file).
   - The integration test drains a pre-seeded inbox directly. It bypasses HTTP and the production cron path.

**Automatic-rejection risk (the four criteria):**

| Criterion                     | Verdict                                                                                                                                             | Residual risk                                                                                                                                                                                                                                                                       |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Duplicate financial movements | **Not found.** Prevented by the `ledger_entries.idempotency_key UNIQUE`, `idempotency_keys` and the state machine, and proven by concurrency tests. | Low                                                                                                                                                                                                                                                                                 |
| Negative balances             | **Not possible.** DB `CHECK` constraints back up the application checks; tested directly.                                                           | Very low                                                                                                                                                                                                                                                                            |
| Risk limits exceeded          | **Not found** for player limits (row lock) or house limits (atomic sharded claims).                                                                 | **Medium:** an evaluator can create unlimited players (H-2), each with its own player limits, and use C-1 to cause unbounded house losses without breaching any configured limit. It could be framed as "limits do not protect the house".                                          |
| Loss of settlement results    | **No result is ever deleted.** Persisted before acknowledgement, retried, dead-lettered.                                                            | **Medium:** a result can get stuck in `FAILED` with no remediation path, leaving the bet open forever (M-1). Production processing also depends on a third-party cron. It was working on 2026-12-19: `overdue = 0` after the production load run left 3,001 never-debited reserves. |

---

## 2. Requirements compliance matrix

Legend: **PASS** = implemented and verified by code plus tests or a live check · **PARTIAL** · **FAIL** · **NOT VERIFIED**.

### A. Core betting operations

| Requirement                             | Status  | Evidence                                                                                                                                                                                                              | Files                                                                   | Missing                                                     |
| --------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------- |
| reserve                                 | PASS    | Zod strict schema → idempotent transaction → player lock → risk score → hard limits → savepoint → wallet, bet and ledger writes → atomic exposure claim → decision row                                                | `packages/db/src/usecases/reserve.ts:46-295`                            | —                                                           |
| debit                                   | PASS    | Player then bet lock; checks player, rejected status, amount and state machine; moves reserved → committed; wakes a waiting settlement                                                                                | `packages/db/src/usecases/debit.ts:18-62`                               | —                                                           |
| settle                                  | PASS    | Stored in `settlement_inbox` before `202`; applied by `processSettlement` in one statement                                                                                                                            | `packages/db/src/usecases/settle.ts:22-197`                             | —                                                           |
| cancel                                  | PASS    | RESERVED → `RESERVE_RELEASE`; DEBITED → `REFUND`; before reserve → tombstone                                                                                                                                          | `packages/db/src/usecases/cancel.ts:12-73`                              | —                                                           |
| Request validation                      | PASS    | `strictObject`, identifier regex, decimal-string money, odds bounds, no duplicate selections, WON requires payout > 0, LOST has no payout                                                                             | `packages/core/src/schemas.ts`                                          | —                                                           |
| Response contracts                      | PASS    | Documented in the OpenAPI spec (`apps/web/src/server/openapi.ts`, served at `/docs`); stored and replayed verbatim                                                                                                    | `packages/db/src/idempotency.ts:83-89`                                  | —                                                           |
| State transitions / invalid transitions | PASS    | Explicit table; everything else is `409 INVALID_TRANSITION` with no effects; settle on RESERVED → `AWAITING_DEBIT`                                                                                                    | `packages/core/src/bet-state.ts:19-31`; unit tests cover the full table | —                                                           |
| Unknown identifiers                     | PASS    | Unknown player → `REJECTED UNKNOWN_PLAYER`. Debit with unknown reserve → transient 404 (not stored). Settle with unknown reserve → retried, then `FAILED` after 20 attempts. Cancel with unknown reserve → tombstone. | reserve.ts:126, debit.ts:21-28, settle.ts:99-104, cancel.ts:26-40       | —                                                           |
| Debit after cancel                      | PASS    | `409 INVALID_TRANSITION`, no movement                                                                                                                                                                                 | debit.ts:39-40                                                          | —                                                           |
| Settlement before debit                 | PASS    | `WAITING_DEBIT`, paid after the debit; tested                                                                                                                                                                         | settle.ts:109-111, debit.ts:53-57                                       | —                                                           |
| Repeated settlement / cancellation      | PASS    | Replayed from the idempotency store; 20 concurrent retries plus 20 processors pay once                                                                                                                                | `settle.int.test.ts:123`, `debit-cancel.int.test.ts:120`                | —                                                           |
| Contradictory provider messages         | PARTIAL | WON then LOST for the same reserve → `409 IDEMPOTENCY_CONFLICT`, first one wins. Cancel versus settle is serialised by the player lock; the loser is `DISCARDED` or `409`.                                            | idempotency.ts:65-74                                                    | A corrected message is never accepted after a bad one (M-1) |
| Atomicity                               | PASS    | One `BEGIN…COMMIT` per operation, wrapping the idempotency key, wallet, ledger, bet, exposure and decision                                                                                                            | `packages/db/src/tx.ts`, idempotency.ts:48                              | —                                                           |

### B. Financial consistency

| Guarantee                                       | Status                                   | Evidence                                                                                                                                                                                                                                                             |
| ----------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rejected bets never change balance              | PASS                                     | Rejection paths write counters, a REJECTED bet and the decision only. An exposure rejection rolls back to `SAVEPOINT exposure` first (reserve.ts:229, 271). Tested in `reserve.int.test.ts:56` and `limits.int.test.ts:151`.                                         |
| Balances never negative                         | PASS                                     | `CHECK (available >= 0)`, `reserved >= 0`, `open_liability >= 0` (`001_init.sql:16-18`). Tested in `ledger.int.test.ts:33,40`.                                                                                                                                       |
| Concurrent requests cannot spend the same funds | PASS                                     | `FOR UPDATE` on the player row (reserve.ts:86-90). Under READ COMMITTED the locked row is re-read after the wait. Tested: 100 concurrent bets with funds for 10 → exactly 10 accepted (`reserve.int.test.ts:95`).                                                    |
| The same operation cannot execute twice         | PASS                                     | `idempotency_keys` PK plus `ledger_entries.idempotency_key UNIQUE` plus the state machine. Tested: 50 concurrent copies → one movement.                                                                                                                              |
| Retries never duplicate ledger movements        | PASS                                     | Same as above. k6 shows `retry_mismatch = 0` across 8 replicas.                                                                                                                                                                                                      |
| Every balance change is auditable               | PASS                                     | `applyMovement` and the settlement CTE always pair a wallet update with a ledger insert. `verifyLedger` recomputes every wallet (`usecases/verify.ts`). DEPOSIT is recorded at player creation (`players.ts:22`).                                                    |
| A failed transaction leaves no partial state    | PASS (by construction)                   | Single transaction, rollback on any error (`tx.ts:17-22`). No fault-injection test (see §9).                                                                                                                                                                         |
| Guarantees hold across instances                | PASS at DB level / PARTIAL at HTTP level | All guarantees live in PostgreSQL. The in-process gate (`player-gate.ts`) is explicitly only a pool-protection optimisation. Local k6 ran 8 web replicas plus nginx, followed by `verify:ledger ok`. No test sends the _same_ request to two instances concurrently. |
| Money representation                            | PASS                                     | `NUMERIC(18,2)` in the database; `bigint` cents and fixed-point odds (×10⁴) in TypeScript (`money.ts`). The only floats are in demo fixtures and k6 helpers, never in balances.                                                                                      |

### C. Idempotency

| Requirement                                 | Status  | Evidence / gap                                                                                                                                        |
| ------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| All four operations idempotent              | PASS    | `runIdempotent` with keys `reserve:`, `debit:`, `settle:` and `cancel:` followed by the `reserveId`                                                   |
| Persistent records with a unique constraint | PASS    | `idempotency_keys.key` PK                                                                                                                             |
| Simultaneous identical requests             | PASS    | The second blocks on the unique index until the first commits, then replays (idempotency.ts:49-76). Tested with 50 and 20 concurrent copies.          |
| Same id, different payload                  | PASS    | SHA-256 of canonical JSON → `409 IDEMPOTENCY_CONFLICT`. Tested for reserve and settle.                                                                |
| Deterministic responses                     | PASS    | The stored response is replayed byte-for-byte; `idempotent-replayed: true` header                                                                     |
| Recovery after restart                      | PASS    | The key commits atomically with its effects, so there is no in-progress state to recover                                                              |
| Transient answers not memoised              | PASS    | `transient: true` deletes the key (unknown reserve 404, `EXPOSURE_BUSY` 503); a `429 PLAYER_BUSY` never starts a transaction                          |
| Weak spot                                   | PARTIAL | Deterministic error answers (`AMOUNT_MISMATCH`, `PLAYER_MISMATCH`, `FAILED` settlement) are memoised, so a _corrected_ retry is refused forever (M-1) |

### D. Out-of-order and durable processing

| Requirement                     | Status                      | Evidence / gap                                                                                                                                                                                                                                                                               |
| ------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Early settlements persisted     | PASS                        | Inbox insert before `202` (settle.ts:33-40)                                                                                                                                                                                                                                                  |
| Processed later / after a crash | PASS                        | Lease plus `SKIP LOCKED` claim (`jobs.ts:24-44`); status re-checked under lock; crashed-worker test (`jobs.int.test.ts:63`)                                                                                                                                                                  |
| Results never lost              | PARTIAL                     | Never deleted. `FAILED` rows have no operator tooling (M-1).                                                                                                                                                                                                                                 |
| Duplicate results harmless      | PASS                        | Tested                                                                                                                                                                                                                                                                                       |
| 20,000 results/minute           | **NOT VERIFIED end-to-end** | DB-level test passes: 20k pre-seeded rows drained in under 60 s (`jobs.int.test.ts:134`). HTTP ingestion (`settle-burst.js`) was never run. Production processes through `after()` plus a cron tick (20 s budget, batch 200, concurrency 8), and that path's throughput is unmeasured (H-5). |
| Queue durability                | PASS                        | The inbox is a Postgres table; `after()` is only an accelerator                                                                                                                                                                                                                              |

### E. Risk engine

| Requirement                            | Status                                           | Evidence / gap                                                                                                                    |
| -------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Potential payout                       | PASS                                             | `stake × Π odds`, floored, with a 1-cent tolerance per selection; a mismatch → `PAYOUT_MISMATCH` (reserve.ts:200-208)             |
| Player exposure                        | PASS                                             | `open_liability` (liability = payout − stake) over RESERVED and DEBITED bets, read under the row lock                             |
| Pending reservations count             | PASS                                             | Liability is added at reserve and released at cancel, expiry or settle                                                            |
| Settled bets release exposure          | PASS                                             | settle.ts:120-127                                                                                                                 |
| Simultaneous bets                      | PASS                                             | Serialised per player; atomic house claims                                                                                        |
| Player activity (velocity, stake jump) | PARTIAL                                          | Fixed-window velocity and stake EWMA, updated under lock. Gameable (M-3).                                                         |
| Multiple selections                    | PASS                                             | Full liability is claimed on every event and market of a combo (conservative)                                                     |
| Live vs pre-match                      | PARTIAL                                          | Only a 10-point `liveShare` signal; no live-specific limits                                                                       |
| Explainable signals                    | PASS                                             | Per-signal value, weight, points and a human-readable detail; each limit's observed value versus its effective limit              |
| Consistent levels                      | PASS                                             | Pure `levelFor` with ordered thresholds enforced by the schema                                                                    |
| Current, consistent data               | PASS for player data / PARTIAL for house signals | House exposure for _scoring_ is a non-locking snapshot. Hard house caps are atomic.                                               |
| Rules editable without deploy          | PASS                                             | `POST /api/admin/rules` → new version; the next reserve applies it (`config.int.test.ts:23`)                                      |
| Persisted, history, who and when       | PASS / PARTIAL                                   | Rows can't be updated or deleted (trigger) and carry author, reason, timestamp and diff. "Who" is the mutable display name (M-4). |
| Which rule caused a rejection          | PASS                                             | `reason_code`, `reason` and `limits[]` on `risk_decisions`                                                                        |
| Reconstruct config of a past decision  | PASS                                             | `risk_decisions.config_version` joined to the immutable version row (`decisions.ts:98-100`); tested (`decisions.int.test.ts:83`)  |

### F. API and performance

| Requirement                      | Status                                                         | Evidence                                                                                                                     |
| -------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1,000 RPS                        | **FAIL (not demonstrated)**                                    | Max ~246 req/s local; 140 req/s at a 1,000 target; production ceiling ~200 RPS (300 RPS saturates). Not reached for the demo |
| p99 < 300 ms                     | **FAIL / NOT VERIFIED**                                        | Local p99 55 s at the 1,000 target. Production p99 393 ms at 100 RPS and 334 ms at 200 RPS (with a ~180 ms network floor)    |
| Pooling, timeouts, error mapping | PASS                                                           | `pg.Pool` (max 20, 5 s connect timeout); idle-error handler; unexpected errors → `503` with `retry-after`                    |
| Indexes                          | PASS (hot path) / PARTIAL (dashboard)                          | See M-7 / L-5                                                                                                                |
| Rate limiting                    | FAIL for the player BFF / PASS (backpressure) for the provider | Provider: 429 per-player queue cap. Player BFF: none (H-2).                                                                  |
| Observability                    | PARTIAL                                                        | JSON logs, `Server-Timing`, per-decision phase timings, back office p50/p95. No metrics backend, tracing or error tracking.  |

### G. Frontend (player)

| Requirement                                               | Status   | Evidence / gap                                                                                                                                      |
| --------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Matches and odds shown                                    | PASS     | `generateMatches` (6 matches, 1X2 markets); `player-front.tsx`                                                                                      |
| Player can bet                                            | PASS     | `POST /api/player/bets` → `placeBet`                                                                                                                |
| Same reserve, debit and settle flow                       | PASS     | The BFF calls the same `reserve`, `debit`, `settle` and `processSettlement` use cases (`player-bff.ts:177-249`). It skips the per-player HTTP gate. |
| Accepted / rejected shown correctly; balance from backend | PASS     | Status from the reserve response; balance re-read from the DB (`player-bff.ts:202`); E2E specs `player-bet`, `player-reject`, `player-settle`       |
| Loading and error states                                  | PASS     | `busy` disables actions; errors surfaced                                                                                                            |
| GANNAR identity                                           | PASS     | `public/brand/*`, design tokens in `globals.css`                                                                                                    |
| Does not bypass backend rules                             | **FAIL** | Risk limits do apply, but odds and markets are trusted from the client, and settlement is client-triggered with a predictable result (C-1)          |

### H. Simulator

| Requirement                                            | Status                    | Evidence / gap                                                                                                         |
| ------------------------------------------------------ | ------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Players, activity, stakes, frequencies, behaviours     | PASS                      | Six seeded profiles (`packages/core/src/simulator.ts`), driven from the back office or the CLI (`scripts/simulate.ts`) |
| Concurrency                                            | PARTIAL                   | The CLI runs players in parallel; each player's bets are sequential                                                    |
| Retries, duplicates, out-of-order, high-volume results | **FAIL in the simulator** | Not generated by either simulator. Covered only by integration tests and k6 (sequential retries only).                 |
| Reproducible                                           | PASS                      | Seeded PRNG                                                                                                            |
| Metrics                                                | PARTIAL                   | Accepted, rejected, settled and reasons per tick; no latency or ledger check                                           |

### I. Back office

| Requirement                                       | Status  | Evidence / gap                                                                                                                     |
| ------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Real backend data                                 | PASS    | All views read `packages/db/src/backoffice.ts`; no mocks found                                                                     |
| Classification, level, signals, analysed requests | PARTIAL | "Level" is `players.last_level`, the last decision's level, overwritten on every request (M-2)                                     |
| Decisions per bet with explanation                | PASS    | `/backoffice/decisions/[id]`                                                                                                       |
| Rules config, versioning, history, diff           | PASS    | `rules-editor.tsx`, `listConfigHistory`                                                                                            |
| Auth and roles                                    | PASS    | Auth0 with a namespaced roles claim; API 401/403; `AUTH_MODE=test` refused in production                                           |
| Operators cannot bypass validations               | PARTIAL | Schema validation and the shard-count immutability guard exist. No cross-field sanity checks, and OPERATOR can publish (M-3, M-4). |
| Failed-settlement handling                        | FAIL    | Not visible beyond a counter in `/api/health` (M-1)                                                                                |

### J. Infrastructure and resilience

| Requirement                        | Status                                 | Evidence / gap                                                                                                              |
| ---------------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Public HTTPS                       | PASS                                   | Verified live                                                                                                               |
| Multi-instance                     | PASS                                   | Stateless web; Postgres is the only state                                                                                   |
| Persistence / migrations           | PASS                                   | Migrations serialised by an advisory lock; idempotent (tested)                                                              |
| Health / readiness                 | PASS                                   | Liveness without I/O; `?deep=1` checks DB, backlog and overdue reservations; `503` when the DB is down                      |
| Graceful shutdown                  | PASS (worker) / platform-managed (web) | Worker finishes its tick on SIGTERM                                                                                         |
| Connection recovery                | PASS                                   | `pool.int.test.ts:8` (server kills idle connections)                                                                        |
| Worker recovery                    | PASS                                   | Lease expiry; loop never dies on an error (`loop.ts`)                                                                       |
| Secrets                            | PASS                                   | Only the SHA-256 of the provider key is stored; constant-time compare; the tick secret must be ≥16 characters; fails closed |
| Logging / metrics / error tracking | PARTIAL                                | JSON logs only                                                                                                              |
| Single points of failure           | PARTIAL                                | Neon Free (single primary); cron-job.org for the durable fallback; one Vercel region (M-6)                                  |
| AWS proposal                       | PARTIAL                                | Fargate web and worker, ALB, RDS Multi-AZ, Secrets Manager, CloudWatch with two cost scenarios. **No diagram** (H-3).       |

### K. Documentation and deliverables

| Deliverable                                           | Status                            | Note                                                                    |
| ----------------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------- |
| Public URL                                            | PASS                              | <https://gannar.vercel.app>                                             |
| Public repository / commit history                    | PASS (not checked for visibility) | `origin` = github.com/linamikaela21/gannar; 30+ conventional commits    |
| Component architecture diagram                        | PASS                              | `docs/diagrams/architecture.md` (minor drift, L-4)                      |
| Lifecycle and failure diagram                         | PASS                              | `docs/diagrams/bet-lifecycle.md` plus "other paths"                     |
| AWS production architecture diagram                   | **FAIL**                          | Prose only (H-3)                                                        |
| README, risk rules and levels, decisions, assumptions | PASS                              | README plus ADR-1…7; ADR-5 documents the rules and levels               |
| AWS monthly cost                                      | PASS                              | `docs/aws-costs.md` (≈ USD 730 / 140)                                   |
| Load scripts / results                                | PASS / PARTIAL                    | Scripts exist; no settle-burst result; p99 missing in production        |
| AI.md                                                 | **PARTIAL**                       | Good content, but line 3 is an "author must complete" placeholder (H-4) |
| Demo video                                            | PASS                              | `docs/demo-video.mp4`. AI only helped list the test cases shown in it   |

---

## 3. Findings

### CRITICAL

#### C-1: Public player demo can be made to pay out on demand (client-chosen odds plus a predictable, client-triggered settlement)

- **Location:**
  - `apps/web/src/server/player-bff.ts:163-210` (`placeBet`)
  - `apps/web/src/server/player-bff.ts:216-251` (`finishBet`)
  - `packages/core/src/fixtures.ts:70-79` (`matchResult`, `betResult`)
  - routes `apps/web/src/app/api/player/{players,bets,bets/[reserveId]/finish}/route.ts`
- **Explanation:**
  - `placeBet` accepts `selections[].odds`, `eventId` and `market` from the request body. It only checks that the odds are syntactically valid; it never compares them with the odds actually offered by `generateMatches`.
  - The outcome of any event is `fnv1a(eventId) % 3`. That is deterministic, has no secret, and the code is public.
  - `finishBet` lets the caller settle their own bet immediately.
  - None of these endpoints require authentication, and `POST /api/player/players` hands out a new 1,000.00 wallet per call.
- **Reproduction** (verified offline with core functions only; not run against production):
  1. `POST /api/player/players` → `{ id }`.
  2. Locally compute `matchResult('any-event-i-choose')` → `HOME`.
  3. `POST /api/player/bets` with `{ playerId, stake: "20.00", selections: [{ eventId: "any-event-i-choose", market: "1X2:HOME", odds: "499.00", isLive: false }] }`. Default config gives score 29, MEDIUM, all limits pass → ACCEPTED and DEBITED.
  4. `POST /api/player/bets/<reserveId>/finish` → `SETTLED_WON`, payout **9,980.00**.
  5. Repeat. Exposure is released on settle, and new players are free.
- **Impact:**
  - Unbounded house loss on the public deployment.
  - It makes the live demo's back office metrics and the evaluator's view of the risk engine meaningless.
  - The ledger stays internally consistent (`verify:ledger` would still pass), which is exactly why this is easy to miss.
- **Fix (S):**
  - In `placeBet`, resolve each selection against the server-side fixture (the matches for the seed, or a server-side catalogue keyed by `eventId`) and take odds and `isLive` from the server. Reject unknown events and markets.
  - Make the result unpredictable: random per event, stored server-side on first finish.
  - Rate-limit and cap player creation (see H-2).

### HIGH

#### H-1: The 1,000 RPS / p99 < 300 ms target is not demonstrated

- **Evidence:**
  - `load/results/local-reserve-1000rps.txt`: target 1,000/s; achieved 140 req/s; p95 31.96 s; p99 55.06 s; 51,197 dropped iterations; threshold ✗.
  - `local-uniform-shards64-pool4.txt`: 246 req/s, p95 2.2 s.
  - `prod-uniform-50rps.txt`: 3,001 reserves at 50/s; median 204 ms; p95 248 ms; max 1.1 s; **p99 not reported**.
  - **Update (staged production run, done after this review):**
    - `prod-uniform-100rps.txt`: 6,000 reserves; p95 283 ms; p99 393 ms; 0 % errors.
    - `prod-uniform-200rps.txt`: 12,001 reserves; p95 256 ms; p99 334 ms; 0 % errors. A first attempt (`prod-uniform-200rps-first.txt`) saturated: 66 % `503`.
    - `prod-uniform-300rps.txt`: saturated, 72 % `503` (`EXPOSURE_BUSY` global and `TEMPORARILY_UNAVAILABLE`), no `500`.
    - Every run has a ~180 ms network floor (test machine in South America → `iad1`), so p99 < 300 ms cannot be shown from there.
    - `verify:ledger` against Neon after all steps: ok (`prod-staged-verify-ledger.json`).
    - **Status: still not demonstrated. The 1,000 RPS target was not reached for the demo;** the measured production ceiling is ~200 RPS, limited by Neon Free (2 CU max).
- **Technical cause** (from the code):
  - About 20 sequential DB round trips per reserve, all while holding the player row lock (see §7).
  - Next.js CPU per request.
  - The global scope touched by every bet.
  - Local runs share one machine between k6, nginx, 8 Node replicas and Postgres.
- **Impact:** most of the 15 "measured performance" points.
- **Fix (L):** see P1-1 and P1-2. At minimum, export p99 (`--summary-trend-stats="avg,med,p(90),p(95),p(99),max"`) and run a staged production test (100 → 250 → 500 RPS) if plan quotas allow.

#### H-2: Player endpoints have no authentication, authorisation or rate limiting

- **Location:**
  - `apps/web/src/app/api/player/players/route.ts`: GET lists every player with balances; POST creates a funded player.
  - `players/[playerId]/route.ts`: any player's history.
  - `bets/route.ts` and `bets/[reserveId]/finish/route.ts`: act as any `playerId`.
- **Impact:**
  - No player data isolation.
  - Sybil bypass of every per-player limit (velocity, stake jump, player liability): just create another player.
  - Unbounded DB growth (each POST adds a player plus a ledger row).
  - Enables C-1.
- **Reproduction:** `curl https://gannar.vercel.app/api/player/players` returns all players. (Not executed during this audit, to avoid pulling user data; the code path is unambiguous.)
- **Fix (M):**
  - Issue an opaque, signed, httpOnly session cookie when a demo player is created, and only allow access to that player.
  - Remove the public list, or limit it to "my players".
  - Add per-IP rate limiting on player creation and bets (Vercel WAF or middleware).

#### H-3: No AWS production architecture diagram

- **Location:** `docs/aws-costs.md` (prose plus cost tables); `docs/diagrams/` holds only the Vercel architecture and the lifecycle.
- **Impact:** an explicit deliverable is missing; costs points in "Infrastructure and diagrams".
- **Fix (S):** add `docs/diagrams/aws.md` with a Mermaid diagram covering:
  - Route 53 → CloudFront/WAF → ALB.
  - ECS Fargate web (multi-AZ, autoscaling) and worker.
  - RDS PostgreSQL Multi-AZ with RDS Proxy.
  - Secrets Manager, CloudWatch, NAT to Auth0.
  - Annotate the settlement path and what replaces `after()` and the cron.

#### H-4: `AI.md` is visibly unfinished

- **Location:** `AI.md:3`: "Este documento lo debe revisar y completar la autora: … las valoraciones personales (qué aportó, qué no) son suyas."
- **Impact:** the AI-usage criterion asks for the candidate's own reflection; the placeholder states it is missing.
- **Fix (S):** remove the placeholder and add a first-person section: what the AI got wrong, what was verified manually, and where judgement overrode it.

#### H-5: 20,000 settlement results per minute not verified end-to-end

- **Evidence:**
  - `load/k6/settle-burst.js` exists, but there is no file for it in `load/results/`.
  - `jobs.int.test.ts:134` inserts 20k inbox rows with SQL (liability 0, no exposure claims) and calls `runWorkerTick` directly.
  - The production durable path is `after()` per request plus one cron call per minute, which runs ≤ 20 s of ticks with batch 200 and concurrency 8 (`apps/web/src/app/api/internal/worker/tick/route.ts`).
- **Impact:** a stated requirement is only NOT VERIFIED.
- **Fix (S/M):** run `settle-burst` locally at 350/s for 60 s and record queue drain time plus `verify:ledger`. Separately, measure the cron-only drain rate (disable `after()` with an env flag) to show the fallback's capacity.

### MEDIUM

#### M-1: A bad provider message permanently blocks the corrected one; FAILED settlements have no remediation path

- **Location:** idempotency.ts:65-74 (payload mismatch → 409), settle.ts:105-118 (`FAILED` on `PLAYER_MISMATCH` / `PAYOUT_EXCEEDS_POTENTIAL`), debit.ts:33-38 (memoised 409s).
- **Scenario:** a provider sends `settle` with a payout above the potential payout (or the wrong `playerId`), then retries with the corrected payload.
  1. The first attempt is stored as `FAILED`.
  2. The retry gets `409 IDEMPOTENCY_CONFLICT` forever.
  3. The bet stays `DEBITED`, keeping the player's `open_liability` and the house exposure claims indefinitely, and the player is never paid.
  4. The only signal is `failed > 0` in `/api/health?deep=1`.
- **Impact:** an evaluator can read this as "settlement result lost". It also slowly erodes exposure capacity.
- **Fix (M):** an ADMIN-only back office view of `FAILED`/`WAITING_DEBIT` inbox rows with "re-queue" and "void (cancel and refund)" actions. Each action is recorded as a new audited row; nothing in the ledger is ever rewritten. Optionally, accept a corrected settlement as a new, explicit `resettle` operation.

#### M-2: Player risk "classification" is just the last request's level

- **Location:** reserve.ts:335-363 (`updateCounters` overwrites `last_level`, `last_score`, `last_signals` on every request); `backoffice.ts` shows those columns.
- **Impact:** a player flips between HIGH and LOW from one bet to the next. There is no persistent classification, escalation or manual flag.
- **Fix (M):** keep a `risk_level` that only escalates automatically (for example, the max over a decay window), allow manual override with an audit trail, and feed it into `levelFactorsBps`.

#### M-3: Risk model weaknesses

- **Location:** `packages/core/src/risk/engine.ts`, `risk-config.ts`.
- **Weaknesses:**
  - Velocity uses a fixed window (`nextWindow`), so a burst straddling the boundary gets about 2× the threshold.
  - The stake EWMA can be ramped up gradually to avoid the stake-jump signal.
  - Default CRITICAL factor is 10 %, not 0, so `RISK_LEVEL_BLOCKED` never fires with the defaults.
  - Live versus pre-match is only a 10-point signal, with no live stake or payout caps.
  - No correlation handling for same-event combos.
  - House-level signals come from a non-locking snapshot. Hard caps are atomic, so this only affects the score.
  - The config schema has no cross-field checks: `minStake > maxStake` and `globalLiability: "0.00"` are both accepted.
- **Fix (M):**
  - A sliding window or token bucket for velocity.
  - Add the stake jump against a longer-term baseline.
  - Live-specific limit multipliers.
  - Cross-field `refine`s plus a "large change" confirmation in the editor.

#### M-4: Rule-change audit identity and separation of duties

- **Location:**
  - `apps/web/src/app/api/admin/rules/route.ts:20` (`changedBy: user.name`)
  - `backoffice-session.ts:47` (name falls back to email, then `sub`)
  - `backoffice-roles.ts:9` (comment claims ADMIN rotates the provider key; there is no such endpoint)
- **Impact:** the author is recorded as a mutable, non-unique display name. Any OPERATOR, not only ADMIN, can change financial limits. There is no four-eyes check.
- **Fix (S):** store the Auth0 `sub` and email alongside the name; restrict publishing to ADMIN (or require a second approver for limit increases); fix the comment.

#### M-5: Load tests do not exercise the hardest assessment conditions

- **Location:** `load/k6/*.js`.
- **Gaps:**
  - Retries are sequential on the same VU. There are no concurrent duplicates and no retry after a timeout.
  - No cancel traffic.
  - No settle-before-debit under load.
  - `settle-burst` was never run.
  - p99 is not exported.
  - DB latency and risk-evaluation latency are not reported, although `risk_decisions.timings` holds them.
  - k6 shares the host with the stack.
- **Fix (M):** see P1-2.

#### M-6: Production resilience depends on platform limits and a third-party cron

- **Points:**
  - The durable settlement fallback is an external cron-job.org job, plus `after()`, which is best-effort.
  - The per-player in-process gate is ineffective across serverless instances, so the 429 backpressure that protected the local pool does not exist globally.
  - Each lambda opens up to 20 connections to the Neon pooler.
  - Neon Free has a single primary.
  - One Vercel region.
  - No error tracking or alerting.
- **Observed:** expiry and settlements were up to date on 2026-12-19.
- **Fix (S/M):**
  - Use a Vercel Cron (or a second independent scheduler) as a redundant trigger.
  - Alert on `/api/health?deep=1` reporting `degraded`.
  - Lower `DB_POOL_MAX` for serverless (2–5).
  - Document the AWS target (H-3), where these issues disappear.

#### M-7: The reserve hot path holds the player lock across about 20 round trips

- **Location:** reserve.ts:52-295.
- **Detail:** per accepted single-selection bet, roughly:
  - Outside the transaction: config version (1) and `ensureShards` (cached).
  - Inside: `BEGIN`, idempotency insert, player lock, config version, `readExposure`, tombstone check, `SAVEPOINT`, wallet update, counter update, bet insert, ledger insert, claim savepoint, 3 shard claims (event, market, global), claims update, decision insert, idempotency update, `COMMIT`.
  - Total ≈ 20 round trips. The wallet and counter updates could be one statement; tombstone, exposure read and config version could be folded into the lock query.
- **Impact:** together with Next.js CPU, this is the throughput ceiling (H-1).
- **Fix (M):** collapse statements into CTEs (as already done for settlement in settle.ts:141-197); target ≤ 10 round trips.

### LOW

| ID  | Finding                                                                                                                                                     | Location                                              | Fix                                                                                  |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------ |
| L-1 | Velocity window uses the app clock (`new Date()`) while expiry uses DB `now()`; clock skew across instances shifts windows                                  | reserve.ts:81                                         | Use `now()` from the database                                                        |
| L-2 | `idempotency_keys`, `risk_decisions` and `ledger_entries` grow without bound (acknowledged in aws-costs.md)                                                 | `001_init.sql`                                        | Partition by month; TTL for idempotency keys older than the provider's retry horizon |
| L-3 | Admin POSTs rely only on the SameSite=Lax session cookie against CSRF; no Origin check                                                                      | `api/admin/rules/route.ts`, `simulator/step/route.ts` | Check `Origin` / `Sec-Fetch-Site` in `adminJson`                                     |
| L-4 | Diagram drift: the architecture says "two web replicas" (compose default is 8); the lifecycle shows config loaded before the player lock (code locks first) | `docs/diagrams/*`                                     | Update the text                                                                      |
| L-5 | Dashboard polling (every 2.5 s) counts open bets with a full scan, because there is no index on `bets.status`                                               | `backoffice.ts:244-247`                               | Read a counter, or add a partial index `WHERE status IN ('RESERVED','DEBITED')`      |
| L-6 | The config cache is process-global and keyed only by version number, not by database                                                                        | `packages/db/src/config.ts:16-37`                     | Key by pool, or include a DB identity                                                |
| L-7 | Cancel tombstones match on `reserveId` only, so a cancel with the wrong `playerId` pre-empts the real reserve                                               | cancel.ts:26-31, reserve.ts:191                       | Compare `player_id` when checking the tombstone                                      |

---

## 4. Financial consistency analysis

**Transaction model.** Every provider operation runs `runIdempotent` → `withTransaction` at PostgreSQL's default READ COMMITTED isolation. Correctness does not rely on snapshot isolation. It relies on:

1. **Row locks taken in a global order:** player → bet → inbox row → exposure shards (events sorted, then markets sorted, then global, then shard number ascending). Every operation follows this order (`bets.ts:20`, `jobs.ts:74-75`, settle.ts:74-80, exposure.ts:28-31). Under READ COMMITTED, `FOR UPDATE` returns the latest committed row version after a wait, so decisions use current data.
2. **Constraints as the last line of defence:** `CHECK >= 0` on balances; `UNIQUE` on ledger idempotency keys; PKs on `bets.reserve_id`, `idempotency_keys.key` and `settlement_inbox.reserve_id`; append-only triggers on the ledger and config history.

**Per operation:**

| Operation       | Locks                           | Effects (all-or-nothing)                                                                                    | Double-execution guard                                        |
| --------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| reserve         | player, then shards (savepoint) | available −stake, reserved +stake, open_liability +L, bet RESERVED, ledger RESERVE, shard claims, decision  | idempotency key; bet PK; ledger key `reserve:<id>`            |
| debit           | player, bet, inbox              | reserved −stake, ledger DEBIT, bet DEBITED, inbox WAITING → PENDING                                         | idempotency key; state machine; ledger key `debit:<id>`       |
| settle (ingest) | none (insert)                   | inbox row PENDING                                                                                           | idempotency key; inbox `UNIQUE(reserve_id)`                   |
| settle (apply)  | player, bet, inbox, shards      | available +payout, open_liability −L, ledger PAYOUT/SETTLE_LOSS, bet SETTLED_*, inbox DONE, shards released | inbox status re-checked under lock; ledger key; state machine |
| cancel          | player, bet, shards             | RESERVE_RELEASE or REFUND, liability and shards released, bet CANCELLED                                     | idempotency key; state machine; ledger key                    |
| expiry          | player, bet, shards             | as cancel, `reason_code = EXPIRED`                                                                          | state machine plus an `expires_at` re-check under lock        |

**The critical question: can two concurrent reserves for one player both pass risk evaluation on stale data and together exceed the permitted exposure?**

**No, for every hard limit.**

- **Player limits.** The first statement after the idempotency insert locks the player row (reserve.ts:86-90). A second reserve for the same player blocks there until the first commits or rolls back, then reads the updated `available`, `open_liability`, `window_count` and `stake_ewma`. Funds, player liability, velocity and stake jump are therefore evaluated serially.
  - Funds: proven by `reserve.int.test.ts:95`.
  - Player liability: no dedicated concurrent test, but it reads the same locked row.
- **House limits (event, market, global).** These are not checked by "read, then decide". `claimExposure` performs an atomic conditional `UPDATE … WHERE used + amount <= cap` on a shard.
  - The fast path is only valid while every shard is within `limit / shards`; the sum of shards then cannot exceed the limit.
  - Otherwise it takes an exact path that locks all shards in ascending order and checks the true total.
  - The only over-cap amount the exact path can create is the floor-rounding remainder (`limit − shards × cap`, under `shards` cents), and it never exceeds the limit itself.
  - Proven under 500 concurrent bets (`limits.int.test.ts:69`) and in the k6 runs (`EXPOSURE_MISMATCH` absent; highest event 97,200 of 250,000).
- **Residual staleness.** `readExposure` (reserve.ts:133) feeds only the _score_ (`eventConcentration`, `houseUtilization`), and it can lag in-flight bets. A slightly lower score can move a bet from HIGH to MEDIUM, which loosens the stake, payout and player-liability caps by the level factor. That is a soft-signal precision issue, not a limit breach. If needed, read the shard totals in the same statement as the claim and re-score after it.
- **Across instances.** Every guarantee above is enforced by PostgreSQL, not by process memory. `withPlayerGate` is documented, and implemented, as a pool-protection optimisation only.

**Duplicate-movement scenarios:**

| Scenario                                                                                     | Result                                                                                                             |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Same `reserveId` (sequential, concurrent, after timeout, after restart, on another instance) | The idempotency key either blocks then replays, or replays directly. Stored response; `Idempotent-Replayed: true`. |
| Response lost after commit                                                                   | The retry replays the committed response                                                                           |
| Same id, different payload                                                                   | `409 IDEMPOTENCY_CONFLICT`, no effects                                                                             |
| Two settlement processors (after(), cron, worker)                                            | Inbox status re-checked under lock; the second sees DONE                                                           |

**Deadlocks.** The fixed lock order prevents cycles. The fast path never waits (`SKIP LOCKED`). Fast-path stray locks are released by `ROLLBACK TO SAVEPOINT exposure_claim` before an exact-path wait (exposure.ts:139-145). No deadlock appeared in 500-way contention or in the k6 runs.

---

## 5. Risk engine analysis

**Model.** `score = round(Σ weightᵢ × signalᵢ)`, where weights sum to 100 (schema-enforced) and each signal is in [0,1]:

| Signal             | Definition                                        | Default weight |
| ------------------ | ------------------------------------------------- | -------------- |
| playerExposure     | (open_liability + L) / playerLiability            | 25             |
| velocity           | requests in current window / threshold (60 s, 10) | 15             |
| stakeJump          | (stake/EWMA − 1) / 9, saturating at 10×           | 15             |
| payout             | potentialPayout / 10,000                          | 15             |
| eventConcentration | (max event exposure + L) / eventLiability         | 10             |
| liveShare          | live selections / selections                      | 10             |
| houseUtilization   | (global + L) / globalLiability                    | 10             |

- **Levels:** LOW < 20 ≤ MEDIUM < 40 ≤ HIGH < 60 ≤ CRITICAL.
- **Level factors:** 100 % / 100 % / 50 % / 10 %, applied to maxStake, maxPayout and playerLiability.
- **Hard limits (always checked):** minStake, factor > 0, maxOdds, plus event, market and global liability (atomic, in the database).

**Strengths:**

- The engine is pure and uses integer arithmetic (bps, cents), so it is reproducible.
- Every decision stores signals with human-readable detail, every limit with observed versus effective value, and the config version.
- Soft scores never _loosen_ hard limits; they only tighten them.

**Weaknesses (see M-2, M-3):**

- Activity signals are easy to game: fixed window, rampable EWMA, per-player only, with unlimited free players in the demo.
- No pre-match versus live distinction beyond one signal.
- CRITICAL does not block by default.
- "Player classification" is the last decision's level.
- The payout signal saturates at 10,000, so above that every bet looks alike.

**A better model without new infrastructure:**

- Keep the linear score.
- Add a persistent, decaying player level that only escalates, with manual override.
- Use a sliding-window velocity, by storing the last N timestamps on the player row or a token bucket.
- Add live-specific caps.
- Set the CRITICAL factor to 0 by default.
- Add cross-field config validation.

All of this fits the existing locked-row update.

**Can rules be bypassed through concurrency?** No (§4). They can be bypassed through **identity** (new players, H-2) and, in the demo, through **input trust** (C-1).

---

## 6. Architecture and infrastructure analysis

- **Shape:**
  - A Next.js app (front, back office, provider API, BFF) on Vercel, region `iad1`.
  - Neon Postgres in `us-east-1` through the pooled endpoint; migrations use the direct URL.
  - Settlement is applied by `after()`, an external cron (`/api/internal/worker/tick`, secret-protected), or `apps/worker` when running locally or in Docker.
  - Shared domain logic lives in `packages/core` (pure) and `packages/db` (transactional use cases).
- **Good decisions:**
  - Postgres as the single source of truth (ADR-1).
  - An inbox table rather than an external queue, which avoids a dual write (ADR-3).
  - Transactional idempotency (ADR-4).
  - Sharded counters rather than `SUM` under SERIALIZABLE (ADR-6).
  - No demo reset, to protect the append-only ledger (ADR-7).
  - The ADRs state alternatives and trade-offs clearly.
- **Single points of failure (production as deployed):**
  - Neon Free primary.
  - cron-job.org as the durable trigger.
  - One region.
  - Auth0 for the back office only, so betting continues if Auth0 is down.
- **One web instance failing:** harmless. Instances are stateless, transactions roll back, and the provider retries; replays are idempotent.
- **AWS proposal:** a sensible, minimal lift (Fargate web and worker, ALB, RDS Multi-AZ). Two gaps:
  - Add **RDS Proxy** (or PgBouncer), because Fargate autoscaling multiplies connection pools.
  - Add **WAF** in front of the ALB for the public player endpoints.
  - The diagram itself is missing (H-3).

---

## 7. Performance analysis

| Kind                         | What we know                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Demonstrated by tests**    | Production: 50 RPS for 60 s, 3,001 reserves, p50 204 ms, p95 248 ms, max 1.1 s, 0 % errors, `verify:ledger` ok. Local: ~246 req/s at p95 2.2 s (8 replicas, uniform); at a 1,000 RPS target, 140 req/s, p95 32 s, 0.89 % non-2xx (429s), no 5xx, 0 retry mismatches. DB level: 20k settlements drained in under 60 s.                                                                                                                                                                               |
| **Theoretically achievable** | Per-player work is serialised by design, so throughput scales with distinct players and with global-scope shards (64). Two ceilings remain: about 20 round trips per reserve while holding locks (M-7), and roughly 3 ms of Next.js CPU per request. On AWS with 6+ dedicated web tasks, RDS on dedicated hardware, and round trips cut in half, 1,000 RPS of mostly distinct players is plausible but **unproven**. Hot-player traffic stays bounded by one row lock (about 1 / transaction time). |
| **Not verified**             | p99 anywhere below saturation; 1,000 RPS; settle ingestion at 333/s over HTTP; production fallback drain rate; behaviour with concurrent identical retries under load.                                                                                                                                                                                                                                                                                                                              |

The local numbers are pessimistic, because k6, nginx, 8 Node replicas and Postgres share one machine. They are still the only evidence, and the brief asks for demonstrated numbers.

---

## 8. Security analysis

| Area                                         | Status                                                   | Notes                                                                                                                                                                                                                            |
| -------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider API authentication                  | Good                                                     | SHA-256 of the key at rest, constant-time compare, fails closed (`provider-handler.ts:30-38`); tested                                                                                                                            |
| Worker tick authentication                   | Good                                                     | Secret of at least 16 characters, constant-time digest compare, fails closed                                                                                                                                                     |
| Back office authentication and authorisation | Good                                                     | Auth0 session with a namespaced roles claim; 401/403 on every admin API; `AUTH_MODE=test` throws in production (`backoffice-roles.ts:42-48`). Preview deployments could still enable test mode; keep it out of Preview env vars. |
| Player authentication and isolation          | **Missing**                                              | H-2                                                                                                                                                                                                                              |
| Odds and amount manipulation                 | Provider: safe. BFF: **unsafe.**                         | The provider is a trusted, authenticated source, and payout = stake × odds is enforced server-side. The BFF trusts client odds and events (C-1).                                                                                 |
| Financial decisions in the backend           | Yes, with one exception                                  | Every money movement goes through `packages/db` use cases. Exception: the BFF decides the settlement _outcome_ from client-chosen inputs.                                                                                        |
| SQL injection                                | None found                                               | All SQL is parameterised. The only interpolations are internal constants (`BACKOFF`, `WINDOW_MINUTES`) and test schema names.                                                                                                    |
| XSS                                          | None found                                               | React escaping; no `dangerouslySetInnerHTML`; display names truncated to 60 characters                                                                                                                                           |
| CSRF                                         | Acceptable                                               | SameSite=Lax session; no Origin check (L-3). Player endpoints have no session, so CSRF does not apply there; they are open anyway.                                                                                               |
| CORS                                         | Default same-origin                                      | —                                                                                                                                                                                                                                |
| Secrets                                      | Good                                                     | `.env.example` contains no secrets; compose holds only a local load-test key hash                                                                                                                                                |
| Logs                                         | Good                                                     | Request id, op, outcome, reason and latency; internal errors are not leaked to clients                                                                                                                                           |
| Endpoint abuse                               | Provider: 429 per player per instance. Player: **none.** | H-2                                                                                                                                                                                                                              |

---

## 9. Test coverage analysis

Existing tests check business guarantees, not just status codes. Balances, ledger counts and `verifyLedger` are asserted against real PostgreSQL. The suite has 225 unit tests, 117 integration tests and 9 E2E specs, and CI runs format, lint, typecheck, unit, integration, E2E and `verify:ledger`.

| #   | Scenario                           | Expected                                           | Implementation                                                  | Test                                                                                  | Proven?                                             |
| --- | ---------------------------------- | -------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------- |
| 1   | Two concurrent bets, same player   | Serialised                                         | Player `FOR UPDATE`                                             | `reserve.int:95`                                                                      | **Yes**                                             |
| 2   | Hundreds simultaneous, same player | Serialised plus backpressure                       | Lock plus gate (429 at 16 per process)                          | `contention.int:174,222`; k6 hot player                                               | **Yes**                                             |
| 3   | Many players at once               | Independent; house caps hold                       | Sharded claims                                                  | `limits.int:69` (500 concurrent)                                                      | **Yes**                                             |
| 4   | Duplicate reserve                  | One movement, same answer                          | Idempotency key                                                 | `reserve.int:65,83`                                                                   | **Yes**                                             |
| 5   | Duplicate debit                    | One DEBIT                                          | Key plus state machine                                          | `debit-cancel.int:62`                                                                 | **Yes**                                             |
| 6   | Duplicate settlement               | One payout                                         | Key plus inbox re-check                                         | `settle.int:123`                                                                      | **Yes**                                             |
| 7   | Settle before debit                | Waits, then pays                                   | WAITING_DEBIT                                                   | `settle.int:141`                                                                      | **Yes**                                             |
| 8   | Cancel racing debit                | Exactly one applies                                | Player lock plus state machine                                  | `debit-cancel.int:129`                                                                | **Yes**                                             |
| 9   | Crash during reserve               | Nothing or everything                              | Single transaction                                              | none (no fault injection)                                                             | By construction only                                |
| 10  | Crash during debit                 | Same                                               | Single transaction                                              | none                                                                                  | By construction only                                |
| 11  | Crash during settlement            | Retried; pays once                                 | Lease expiry plus status re-check                               | `jobs.int:63` (zombie worker)                                                         | **Yes** (worker level)                              |
| 12  | DB failure mid-transaction         | Rollback, 503, provider retries                    | `withTransaction` → 503                                         | `pool.int:8`, `health.int:41`                                                         | Partial                                             |
| 13  | Restart while processing           | Replays recover                                    | Key committed with effects                                      | none at HTTP level                                                                    | Partial                                             |
| 14  | Two instances, same request        | One effect                                         | DB unique key                                                   | Concurrent copies via separate connections; k6 across 8 replicas (sequential retries) | DB level: yes. Cross-process concurrent: no.        |
| 15  | Config change during traffic       | Each decision consistent with its recorded version | Config read in the transaction; publish takes an EXCLUSIVE lock | `config.int:23,101`                                                                   | Partial (no concurrent publish plus reserve test)   |
| 16  | Exposure limit via concurrent bets | Never exceeded                                     | Atomic claims; player lock                                      | `limits.int:69,114`; k6                                                               | **Yes** (house); by construction (player liability) |
| 17  | Reused key, different payload      | 409, no effect                                     | Payload hash                                                    | `reserve.int:74`, `settle.int:131`                                                    | **Yes**                                             |
| 18  | Retry after lost response          | Original answer                                    | Stored response                                                 | `reserve.int:65`, `provider-handler.int:120`; k6 `retry_mismatch=0`                   | **Yes**                                             |

**Missing tests worth adding:**

- (a) Fault injection: kill the backend with `pg_terminate_backend` mid-transaction and assert no partial state.
- (b) Two separate `pg.Pool`s (simulating two instances) sending the same reserve concurrently.
- (c) Concurrent bets that hit `PLAYER_LIABILITY`.
- (d) Publishing a config while 100 reserves are in flight, then asserting each decision is consistent with its `config_version`.
- (e) BFF odds and event validation (after the C-1 fix).
- (f) A corrected settlement after a FAILED one (after the M-1 fix).

---

## 10. Official rubric score

| Area                                             |     Max |  Score | Justification                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------ | ------: | -----: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Financial consistency under load and failures    |      25 | **21** | Atomic transactions, constraints, lock order, idempotency, durable inbox, `verifyLedger`, and multi-replica load followed by a clean ledger. Deductions: no fault-injection or cross-process duplicate test; FAILED settlements cannot be remediated; production durability depends on an external cron. |
| Risk detection, rules, levels and justification  |      20 | **14** | Explainable, versioned, reconstructable, editable without deploy, history with diff. Deductions: last-level "classification"; gameable activity signals; no live limits; weak author identity; demo odds trust (C-1).                                                                                    |
| Infrastructure and diagrams                      |      15 |  **9** | Live HTTPS, health and readiness, stateless multi-instance, ADRs, two diagrams, cost estimate. Deductions: no AWS diagram; SPOFs (Neon Free, third-party cron); no metrics or error tracking.                                                                                                            |
| Measured performance                             |      15 |  **4** | Honest, reproducible numbers with post-run consistency checks. Target not met: ~250 req/s local, 50 RPS in production, p99 not reported.                                                                                                                                                                 |
| Frontend, simulator and back office              |      10 |  **7** | All three exist, use real data and the same use cases, and have E2E coverage. Deductions: exploitable BFF, no player isolation, simulator lacks retries, duplicates and out-of-order results.                                                                                                            |
| Engineering decisions, alternatives and AI usage |      10 |  **7** | Excellent ADRs with alternatives. AI.md is substantive but marked unfinished.                                                                                                                                                                                                                            |
| Code quality and tests                           |       5 |  **5** | Strict TypeScript, clean lint, 342 passing tests against real Postgres, CI with E2E plus ledger verification.                                                                                                                                                                                            |
| **Total**                                        | **100** | **67** | Below the 70 pass mark. P0 fixes plausibly add 6–9 points (→ ~73–76).                                                                                                                                                                                                                                    |

---

## 11. Prioritised remediation plan

### P0: Must fix before any evaluation

| ID   | Task                                                                                                                                                     | Size | Modules                                                        | Depends on | Acceptance criteria                                                                                                               | Suggested tests                                                                                                                                      |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | -------------------------------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0-1 | **Close C-1.** Server-side odds and events in `placeBet`; unpredictable stored match results                                                             | S    | `player-bff.ts`, `fixtures.ts`, `player-front.tsx`             | —          | Client odds, `isLive` and unknown event ids are ignored or rejected; a result cannot be computed before finishing                 | Int: bet with odds "499.00" on an offered 2.10 market is priced at 2.10 or rejected; unknown `eventId` → 400; result differs from `fnv1a` prediction |
| P0-2 | **Minimal player isolation and rate limiting (H-2).** Signed httpOnly cookie per created player; drop the public list; per-IP limit on creation and bets | M    | `api/player/*`, `player-bff.ts`, `proxy.ts`                    | —          | Another player's id → 403/404; creation capped per IP; e2e still green                                                            | Int: access with foreign `playerId` refused; e2e: create, bet, reload keeps access                                                                   |
| P0-3 | **AWS architecture diagram (H-3)**                                                                                                                       | S    | `docs/diagrams/aws.md`, README, aws-costs.md                   | —          | Mermaid diagram with ALB/WAF, Fargate web+worker, RDS Multi-AZ + Proxy, Secrets, CloudWatch, Auth0 egress; linked from the README | Render check on GitHub                                                                                                                               |
| P0-4 | **Finish AI.md (H-4)**                                                                                                                                   | S    | `AI.md`                                                        | —          | Placeholder removed; first-person reflection; concrete examples of AI errors caught                                               | —                                                                                                                                                    |
| P0-5 | **Run and publish `settle-burst` (H-5) and p99 everywhere**                                                                                              | S    | `load/run-local.sh`, `load/k6/lib.js` options, `load/results/` | —          | Result file shows ≥ 20,000 settles in 60 s ingested, queue drain time, `verify:ledger ok`; all summaries include p(99)            | k6 thresholds `p(99)<300` reported (pass or fail, honestly)                                                                                          |

### P1: Before a production-oriented review

| ID   | Task                                                                                                                                                                | Size | Modules                                                | Depends on | Acceptance criteria                                                                                  | Suggested tests                                                                   |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ------------------------------------------------------ | ---------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| P1-1 | Cut reserve round trips (M-7): merge wallet and counter updates, fold the tombstone, config version and exposure read into fewer statements                         | M    | `usecases/reserve.ts`, `exposure.ts`                   | —          | ≤ 10 round trips per single-selection accept (assert as in `settle.int:90`); all int tests green     | Round-trip-count test; existing concurrency tests                                 |
| P1-2 | Realistic load suite (M-5): concurrent duplicate retries, timeout retries, cancels, settle-before-debit, mixed settle; k6 on a separate host; staged production run | M    | `load/k6/*`                                            | P0-5       | Report per op p50/p95/p99, error rate, retry mismatches, ledger check; rate stepped until SLO breaks | —                                                                                 |
| P1-3 | FAILED / WAITING_DEBIT remediation (M-1): admin view plus audited re-queue and void actions                                                                         | M    | `backoffice.ts`, new admin route and page, `settle.ts` | —          | Stuck bet resolvable without SQL; every action audited; ledger never rewritten                       | Int: FAILED → void refunds once and releases exposure; double click is idempotent |
| P1-4 | Fault-injection and cross-instance tests (§9 a–d)                                                                                                                   | M    | `packages/db/src/*.int.test.ts`                        | —          | Four new tests pass                                                                                  | As listed in §9                                                                   |
| P1-5 | Redundant settlement trigger and alerting (M-6); `DB_POOL_MAX` 2–5 on Vercel                                                                                        | S    | Vercel config, docs                                    | —          | Two independent schedulers; alert when deep health is degraded                                       | Manual: disable one scheduler, backlog still drains                               |
| P1-6 | Audit identity and permissions (M-4): store `sub`/email; ADMIN-only publish or approval for increases; fix the role comment                                         | S    | `api/admin/rules/route.ts`, `config.ts`, roles         | —          | History shows a stable identity; OPERATOR publish → 403 (if chosen)                                  | E2E `backoffice-rules` updated                                                    |

### P2: Important improvements

| ID   | Task                                                                                                      | Size | Modules                                                    | Acceptance criteria                                           |
| ---- | --------------------------------------------------------------------------------------------------------- | ---- | ---------------------------------------------------------- | ------------------------------------------------------------- |
| P2-1 | Persistent, decaying player risk level with manual override (M-2)                                         | M    | `reserve.ts`, schema (new migration), back office          | Level does not drop on a single benign bet; overrides audited |
| P2-2 | Risk model hardening (M-3): sliding velocity, live caps, CRITICAL factor 0, cross-field config validation | M    | `packages/core/src/risk/*`, `risk-config.ts`, rules editor | `minStake > maxStake` rejected; boundary burst detected       |
| P2-3 | Simulator: retries, duplicate sends, out-of-order settle, cancels, per-tick latency                       | S    | `packages/core/src/simulator.ts`, `scripts/simulate.ts`    | Simulator run followed by `verify:ledger ok`                  |
| P2-4 | Origin check on admin mutations (L-3)                                                                     | S    | `admin-route.ts`                                           | Cross-origin POST → 403                                       |

### P3: Optional

| ID   | Task                                                                                             | Size |
| ---- | ------------------------------------------------------------------------------------------------ | ---- |
| P3-1 | DB clock for velocity (L-1)                                                                      | S    |
| P3-2 | Partition ledger and decisions; TTL on idempotency keys (L-2)                                    | M    |
| P3-3 | Partial index or counter for open bets in the dashboard (L-5)                                    | S    |
| P3-4 | Config cache keyed per database (L-6); tombstone compares `player_id` (L-7); diagram drift (L-4) | S    |
| P3-5 | Metrics and error tracking (OpenTelemetry or Sentry)                                             | M    |

---

## 12. Final verdict

**READY AFTER CRITICAL FIXES**

- **Why not NOT READY:** the part of the assessment that matters most and is hardest to fake is financial consistency under concurrency and failures, and it is implemented correctly and proven against real PostgreSQL. No path to a duplicate movement, a negative balance, a breached configured limit, or a deleted settlement result was found. The test suite (342 passing tests, CI with E2E and ledger verification) and the ADRs are well above typical submissions.
- **Why not READY FOR TECHNICAL EVALUATION:**
  - The public demo has an exploitable trust boundary (C-1) and no player isolation (H-2), which a reviewer probing "manipulation of odds and player IDs" will find quickly.
  - Two explicit deliverables are missing or unfinished: the AWS diagram and AI.md.
  - One volume requirement is unverified: 20k results per minute.
  - With these open, the estimated score (67) is below the pass mark.
- **After P0** (one or two days of work), the estimate rises to about 73–76. The remaining structural risk is **performance (H-1)**. It should be addressed with P1-1 and P1-2, and presented as it already is in the README: an honest, measured shortfall with a credible scaling path, not a claim.
