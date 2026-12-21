import {
  computePayout,
  effectivePlayerLevel,
  evaluateLimits,
  exposureShardsFor,
  formatMoney,
  nextEwma,
  nextPlayerLevel,
  nextWindow,
  parseMoney,
  parseOdds,
  reserveRequestSchema,
  scoreRisk,
  type ReserveRequest,
  type PlayerLevelState,
  type RiskConfig,
  type RiskLevel,
  type RiskScore,
} from '@gannar/core';
import type pg from 'pg';
import { loadCurrentConfig } from '../config';
import {
  claimExposure,
  ensureShards,
  exposureTargets,
  GLOBAL_KEY,
  playerShardHash,
  readExposure,
  type ExposureTarget,
} from '../exposure';
import { recordDecision, type DecisionLimit } from '../decisions';
import { runIdempotent, validationError, type OperationResult, type Outcome } from '../idempotency';

interface PlayerRow {
  currency: string;
  available: string;
  reserved: string;
  open_liability: string;
  window_started_at: Date | null;
  window_count: number;
  stake_ewma: string | null;
  risk_level: RiskLevel | null;
  risk_level_since: Date | null;
  risk_level_override: RiskLevel | null;
}

const SCOPE_REASON = {
  event: 'EVENT_LIABILITY',
  market: 'MARKET_LIABILITY',
  global: 'GLOBAL_LIABILITY',
} as const;

export async function reserve(pool: pg.Pool, raw: unknown): Promise<OperationResult> {
  const t0 = performance.now();
  const parsed = reserveRequestSchema.safeParse(raw);
  if (!parsed.success) return validationError(parsed.error.issues);
  const r = parsed.data;

  // Shard rows for new events/markets are created outside the bet transaction.
  const { config } = await loadCurrentConfig(pool);
  await ensureShards(pool, targetsFor(r, config));

  return runIdempotent(
    pool,
    { key: `reserve:${r.reserveId}`, operation: 'reserve', reserveId: r.reserveId, payload: r },
    (client) => decide(client, r, t0),
  );
}

function targetsFor(r: ReserveRequest, config: RiskConfig): ExposureTarget[] {
  const { limits } = config;
  return exposureTargets(
    r.selections,
    {
      event: parseMoney(limits.eventLiability),
      market: parseMoney(limits.marketLiability),
      global: parseMoney(limits.globalLiability),
    },
    (scope) => exposureShardsFor(config, scope),
  );
}

async function decide(client: pg.PoolClient, r: ReserveRequest, t0: number): Promise<Outcome> {
  const stake = parseMoney(r.stake);
  const payout = parseMoney(r.potentialPayout);
  const liability = payout > stake ? payout - stake : 0n;
  const odds = r.selections.map((s) => parseOdds(s.odds));
  const now = new Date();
  const timer = phaseTimer();

  // 1. Lock the wallet row: serialises every money decision for this player
  //    (reserve, debit, cancel and settle all take this lock first).
  const { rows } = await client.query<PlayerRow>(
    `SELECT currency, available, reserved, open_liability, window_started_at, window_count, stake_ewma,
            risk_level, risk_level_since, risk_level_override
       FROM players WHERE id = $1 FOR UPDATE`,
    [r.playerId],
  );
  const player = rows[0];
  timer.mark('lockMs');

  // 2. Configuration in force for this transaction.
  const { version, config } = await loadCurrentConfig(client);
  const targets = targetsFor(r, config);
  timer.mark('configMs');

  const decision = {
    reserveId: r.reserveId,
    playerId: r.playerId,
    configVersion: version,
    playerLevel: null as RiskLevel | null,
    exposure: { liability: formatMoney(liability) } as Record<string, unknown>,
    limits: [] as DecisionLimit[],
  };
  const record = async (
    outcome: 'ACCEPTED' | 'REJECTED',
    reasonCode: string | null,
    reason: string | null,
    score: RiskScore | null,
  ): Promise<number> => {
    timer.mark('writeMs');
    return recordDecision(client, {
      ...decision,
      outcome,
      reasonCode,
      reason,
      score: score?.score ?? null,
      level: score?.level ?? null,
      signals: score?.signals ?? {},
      timings: timer.timings,
      latencyMs: performance.now() - t0,
    });
  };

  if (!player) {
    const reason = `Player ${r.playerId} does not exist`;
    const id = await record('REJECTED', 'UNKNOWN_PLAYER', reason, null);
    return rejected(r, 'UNKNOWN_PLAYER', reason, id);
  }

  // 3. Behaviour score (pure) from the locked counters and a snapshot of house exposure.
  const exposure = await readExposure(client, targets);
  const eventExposures = targets
    .filter((t) => t.scope === 'event')
    .map((t) => exposure.get(`event|${t.key}`) ?? 0n);
  const input = {
    stake,
    potentialPayout: payout,
    liability,
    odds,
    liveSelections: r.selections.filter((s) => s.isLive).length,
    totalSelections: r.selections.length,
    player: {
      openLiability: parseMoney(player.open_liability),
      windowCount: player.window_count,
      windowStartedAt: player.window_started_at,
      stakeEwma: player.stake_ewma === null ? null : parseMoney(player.stake_ewma),
    },
    house: {
      maxEventExposure: eventExposures.reduce((a, b) => (b > a ? b : a), 0n),
      globalExposure: exposure.get(`global|${GLOBAL_KEY}`) ?? 0n,
    },
    now,
  };
  const score = scoreRisk(input, config);
  const window = nextWindow(
    player.window_started_at,
    player.window_count,
    now,
    config.signals.velocityWindowSec,
  );
  // The player's own level (manual override first) caps this bet if it is stricter than the
  // bet's level; this request then feeds the automatic level (it only escalates on its own).
  const playerLevel = effectivePlayerLevel(player.risk_level, player.risk_level_override);
  decision.playerLevel = playerLevel;
  const level = nextPlayerLevel(
    { level: player.risk_level, since: player.risk_level_since },
    score.level,
    now,
    config.playerLevelDecaySec,
  );
  decision.exposure = {
    liability: formatMoney(liability),
    playerOpenLiability: player.open_liability,
    scopes: Object.fromEntries(
      targets.map((t) => [
        `${t.scope}:${t.key}`,
        formatMoney(exposure.get(`${t.scope}|${t.key}`) ?? 0n),
      ]),
    ),
  };
  timer.mark('scoreMs');

  const reject = async (code: string, reason: string): Promise<Outcome> => {
    await updateCounters(client, r.playerId, score, window, level, null, false);
    await insertBet(client, r, liability, 'REJECTED', code, [], config.reservationTtlSec);
    const id = await record('REJECTED', code, reason, score);
    return rejected(
      r,
      code,
      reason,
      id,
      { available: player.available, reserved: player.reserved },
      score,
      version,
    );
  };

  // 4. Request-level checks.
  const tombstone = await client.query('SELECT 1 FROM cancel_tombstones WHERE reserve_id = $1', [
    r.reserveId,
  ]);
  if (tombstone.rowCount !== 0) {
    return reject('CANCELLED_BEFORE_RESERVE', 'A cancel for this reserveId was already received');
  }
  if (player.currency !== r.currency) {
    return reject('CURRENCY_MISMATCH', `Wallet currency is ${player.currency}`);
  }
  const expected = computePayout(stake, odds);
  const diff = payout > expected ? payout - expected : expected - payout;
  if (diff > BigInt(r.selections.length)) {
    // one cent of rounding tolerated per multiplication
    return reject(
      'PAYOUT_MISMATCH',
      `potentialPayout ${r.potentialPayout} != stake x odds ${formatMoney(expected)}`,
    );
  }
  if (parseMoney(player.available) < stake) {
    return reject(
      'INSUFFICIENT_FUNDS',
      `Available ${player.available} is lower than stake ${r.stake}`,
    );
  }

  // 5. Hard limits (always), tightened by the level factor.
  const limits = evaluateLimits(input, score, config, playerLevel);
  decision.limits = [...limits.checks];
  timer.mark('limitsMs');
  if (limits.failed) {
    const f = limits.failed;
    return reject(f.code, `${f.code}: observed ${f.observed}, limit ${f.limit} (${limits.level})`);
  }

  // 6. Accept writes first (only this player's row and new rows), inside a savepoint.
  //    The shared exposure shards are claimed LAST, so they stay locked only for the short tail
  //    of the transaction: every bet takes a global shard, and that hold time is the ceiling of
  //    the whole service's throughput.
  await client.query('SAVEPOINT exposure');
  const updated = await client.query<{ available: string; reserved: string }>(
    `UPDATE players
        SET available = available - $2, reserved = reserved + $2,
            open_liability = open_liability + $3, updated_at = now()
      WHERE id = $1
      RETURNING available, reserved`,
    [r.playerId, r.stake, formatMoney(liability)],
  );
  const after = updated.rows[0];
  if (!after) throw new Error('player vanished while locked');
  await updateCounters(
    client,
    r.playerId,
    score,
    window,
    level,
    nextEwma(input.player.stakeEwma, stake, config.signals.ewmaAlphaBps),
    true,
  );
  await insertBet(client, r, liability, 'RESERVED', null, [], config.reservationTtlSec);
  await client.query(
    `INSERT INTO ledger_entries (player_id, reserve_id, kind, amount, available_after, reserved_after, idempotency_key)
     VALUES ($1, $2, 'RESERVE', $3, $4, $5, $6)`,
    [r.playerId, r.reserveId, r.stake, after.available, after.reserved, `reserve:${r.reserveId}`],
  );

  // 7. Event / market / global exposure: atomic claim on sharded counters. A failed claim
  //    rolls back the accept writes above and records a rejection instead.
  const claim = await claimExposure(client, targets, liability, playerShardHash(r.playerId));
  timer.mark('exposureMs');
  if (!claim.ok && 'busy' in claim) {
    // Not a decision: the house exposure counters were saturated by in-flight bets. Undo the
    // accept writes and answer 503 without storing anything; the provider retries.
    await client.query('ROLLBACK TO SAVEPOINT exposure');
    return {
      httpStatus: 503,
      body: { error: 'EXPOSURE_BUSY', reserveId: r.reserveId, scope: claim.scope },
      transient: true,
    };
  }
  decision.limits.push(...exposureChecks(targets, exposure, liability, claim.ok ? null : claim));
  if (!claim.ok) {
    await client.query('ROLLBACK TO SAVEPOINT exposure');
    return reject(
      SCOPE_REASON[claim.scope],
      `${claim.scope} ${claim.key} cannot take ${formatMoney(liability)} more (limit ${claim.limit})`,
    );
  }
  // (The savepoint is released by COMMIT; no extra round trip while the shards are held.)
  decision.exposure = { ...decision.exposure, claims: claim.claims };
  await client.query('UPDATE bets SET exposure_claims = $2 WHERE reserve_id = $1', [
    r.reserveId,
    JSON.stringify(claim.claims),
  ]);
  const decisionId = await record('ACCEPTED', null, null, score);

  return {
    httpStatus: 200,
    body: {
      reserveId: r.reserveId,
      status: 'ACCEPTED',
      decisionId,
      balance: { available: after.available, reserved: after.reserved },
      risk: { score: score.score, level: score.level, configVersion: version },
    },
  };
}

/** One check per exposure scope type (the worst key), for the decision explanation. */
function exposureChecks(
  targets: readonly ExposureTarget[],
  current: Map<string, bigint>,
  liability: bigint,
  failed: { scope: string; key: string } | null,
): DecisionLimit[] {
  return (['event', 'market', 'global'] as const).map((scope) => {
    const ofScope = targets.filter((t) => t.scope === scope);
    const worst = ofScope.reduce<ExposureTarget | undefined>((acc, t) => {
      const v = current.get(`${t.scope}|${t.key}`) ?? 0n;
      const best = acc ? (current.get(`${acc.scope}|${acc.key}`) ?? 0n) : -1n;
      return v > best ? t : acc;
    }, undefined);
    const t = (failed && ofScope.find((x) => x.key === failed.key)) ?? worst;
    const observed = (t ? (current.get(`${t.scope}|${t.key}`) ?? 0n) : 0n) + liability;
    return {
      code: SCOPE_REASON[scope],
      passed: failed?.scope !== scope,
      limit: t ? formatMoney(t.limit) : '0.00',
      observed: formatMoney(observed),
    };
  });
}

function phaseTimer(): { mark: (phase: string) => void; timings: Record<string, number> } {
  const timings: Record<string, number> = {};
  let last = performance.now();
  return {
    timings,
    mark(phase) {
      const now = performance.now();
      timings[phase] = Math.round((now - last) * 1000) / 1000;
      last = now;
    },
  };
}

async function updateCounters(
  client: pg.PoolClient,
  playerId: string,
  score: RiskScore,
  window: { startedAt: Date; count: number },
  level: PlayerLevelState,
  ewma: bigint | null,
  accepted: boolean,
): Promise<void> {
  await client.query(
    `UPDATE players
        SET requests_analyzed = requests_analyzed + 1,
            accepted_count = accepted_count + $2::int,
            rejected_count = rejected_count + (1 - $2::int),
            window_started_at = $3, window_count = $4,
            stake_ewma = COALESCE($5, stake_ewma),
            last_score = $6, last_level = $7, last_signals = $8,
            risk_level = $9, risk_level_since = $10, updated_at = now()
      WHERE id = $1`,
    [
      playerId,
      accepted ? 1 : 0,
      window.startedAt,
      window.count,
      ewma === null ? null : formatMoney(ewma),
      score.score,
      score.level,
      JSON.stringify(score.signals),
      level.level,
      level.since,
    ],
  );
}

async function insertBet(
  client: pg.PoolClient,
  r: ReserveRequest,
  liability: bigint,
  status: 'RESERVED' | 'REJECTED',
  reasonCode: string | null,
  claims: unknown[],
  ttlSec: number,
): Promise<void> {
  await client.query(
    `INSERT INTO bets (reserve_id, player_id, currency, stake, potential_payout, liability, status,
                       selections, exposure_claims, reason_code, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
             CASE WHEN $7 = 'RESERVED' THEN now() + make_interval(secs => $11) END)`,
    [
      r.reserveId,
      r.playerId,
      r.currency,
      r.stake,
      r.potentialPayout,
      formatMoney(liability),
      status,
      JSON.stringify(r.selections),
      JSON.stringify(claims),
      reasonCode,
      ttlSec,
    ],
  );
}

function rejected(
  r: ReserveRequest,
  reasonCode: string,
  reason: string,
  decisionId: number,
  balance?: { available: string; reserved: string },
  score?: RiskScore,
  configVersion?: number,
): Outcome {
  return {
    httpStatus: 200,
    body: {
      reserveId: r.reserveId,
      status: 'REJECTED',
      reasonCode,
      reason,
      decisionId,
      ...(balance ? { balance } : {}),
      ...(score ? { risk: { score: score.score, level: score.level, configVersion } } : {}),
    },
  };
}
