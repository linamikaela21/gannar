import {
  computePayout,
  evaluateLimits,
  formatMoney,
  nextEwma,
  nextWindow,
  parseMoney,
  parseOdds,
  reserveRequestSchema,
  scoreRisk,
  type ReserveRequest,
  type RiskScore,
} from '@gannar/core';
import type pg from 'pg';
import { loadCurrentConfig } from '../config';
import {
  claimExposure,
  ensureShards,
  exposureTargets,
  GLOBAL_KEY,
  preferredShard,
  readExposure,
  type ExposureTarget,
} from '../exposure';
import { runIdempotent, validationError, type OperationResult, type Outcome } from '../idempotency';

interface PlayerRow {
  currency: string;
  available: string;
  reserved: string;
  open_liability: string;
  window_started_at: Date | null;
  window_count: number;
  stake_ewma: string | null;
}

const SCOPE_REASON = {
  event: 'EVENT_LIABILITY',
  market: 'MARKET_LIABILITY',
  global: 'GLOBAL_LIABILITY',
} as const;

export async function reserve(pool: pg.Pool, raw: unknown): Promise<OperationResult> {
  const parsed = reserveRequestSchema.safeParse(raw);
  if (!parsed.success) return validationError(parsed.error.issues);
  const r = parsed.data;

  // Shard rows for new events/markets are created outside the bet transaction.
  const { config } = await loadCurrentConfig(pool);
  await ensureShards(pool, targetsFor(r, config.limits), config.exposureShards);

  return runIdempotent(
    pool,
    { key: `reserve:${r.reserveId}`, operation: 'reserve', reserveId: r.reserveId, payload: r },
    (client) => decide(client, r),
  );
}

function targetsFor(
  r: ReserveRequest,
  limits: { eventLiability: string; marketLiability: string; globalLiability: string },
): ExposureTarget[] {
  return exposureTargets(r.selections, {
    event: parseMoney(limits.eventLiability),
    market: parseMoney(limits.marketLiability),
    global: parseMoney(limits.globalLiability),
  });
}

async function decide(client: pg.PoolClient, r: ReserveRequest): Promise<Outcome> {
  const stake = parseMoney(r.stake);
  const payout = parseMoney(r.potentialPayout);
  const liability = payout > stake ? payout - stake : 0n;
  const odds = r.selections.map((s) => parseOdds(s.odds));
  const now = new Date();

  // 1. Lock the wallet row: serialises every money decision for this player
  //    (reserve, debit, cancel and settle all take this lock first).
  const { rows } = await client.query<PlayerRow>(
    `SELECT currency, available, reserved, open_liability, window_started_at, window_count, stake_ewma
       FROM players WHERE id = $1 FOR UPDATE`,
    [r.playerId],
  );
  const player = rows[0];
  if (!player) return rejected(r, 'UNKNOWN_PLAYER', `Player ${r.playerId} does not exist`);

  // 2. Configuration in force for this transaction.
  const { version, config } = await loadCurrentConfig(client);
  const targets = targetsFor(r, config.limits);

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

  const reject = async (code: string, reason: string): Promise<Outcome> => {
    await updateCounters(client, r.playerId, score, window, null, false);
    await insertBet(client, r, liability, 'REJECTED', code, [], config.reservationTtlSec);
    return rejected(
      r,
      code,
      reason,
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
  const limits = evaluateLimits(input, score, config);
  if (limits.failed) {
    const f = limits.failed;
    return reject(f.code, `${f.code}: observed ${f.observed}, limit ${f.limit} (${score.level})`);
  }

  // 6. Event / market / global exposure: atomic claim on sharded counters.
  await client.query('SAVEPOINT exposure');
  const claim = await claimExposure(
    client,
    targets,
    liability,
    config.exposureShards,
    preferredShard(r.playerId, config.exposureShards),
  );
  if (!claim.ok) {
    await client.query('ROLLBACK TO SAVEPOINT exposure');
    return reject(
      SCOPE_REASON[claim.scope],
      `${claim.scope} ${claim.key} cannot take ${formatMoney(liability)} more (limit ${claim.limit}, ${String(config.exposureShards)} shards of ${claim.perShardCap})`,
    );
  }
  await client.query('RELEASE SAVEPOINT exposure');

  // 7. Accept: move the stake to reserved and record everything.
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
    nextEwma(input.player.stakeEwma, stake, config.signals.ewmaAlphaBps),
    true,
  );
  await insertBet(client, r, liability, 'RESERVED', null, claim.claims, config.reservationTtlSec);
  await client.query(
    `INSERT INTO ledger_entries (player_id, reserve_id, kind, amount, available_after, reserved_after, idempotency_key)
     VALUES ($1, $2, 'RESERVE', $3, $4, $5, $6)`,
    [r.playerId, r.reserveId, r.stake, after.available, after.reserved, `reserve:${r.reserveId}`],
  );

  return {
    httpStatus: 200,
    body: {
      reserveId: r.reserveId,
      status: 'ACCEPTED',
      balance: { available: after.available, reserved: after.reserved },
      risk: { score: score.score, level: score.level, configVersion: version },
    },
  };
}

async function updateCounters(
  client: pg.PoolClient,
  playerId: string,
  score: RiskScore,
  window: { startedAt: Date; count: number },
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
            last_score = $6, last_level = $7, last_signals = $8, updated_at = now()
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
      ...(balance ? { balance } : {}),
      ...(score ? { risk: { score: score.score, level: score.level, configVersion } } : {}),
    },
  };
}
