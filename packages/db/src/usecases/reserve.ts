import {
  computePayout,
  formatMoney,
  parseMoney,
  parseOdds,
  reserveRequestSchema,
  type ReserveRequest,
} from '@gannar/core';
import type pg from 'pg';
import { runIdempotent, validationError, type OperationResult, type Outcome } from '../idempotency';

const DEFAULT_TTL_SEC = 600;

interface PlayerRow {
  currency: string;
  available: string;
  reserved: string;
}

export async function reserve(pool: pg.Pool, raw: unknown): Promise<OperationResult> {
  const parsed = reserveRequestSchema.safeParse(raw);
  if (!parsed.success) return validationError(parsed.error.issues);
  const r = parsed.data;

  return runIdempotent(
    pool,
    { key: `reserve:${r.reserveId}`, operation: 'reserve', reserveId: r.reserveId, payload: r },
    (client) => decide(client, r),
  );
}

async function decide(client: pg.PoolClient, r: ReserveRequest): Promise<Outcome> {
  const stake = parseMoney(r.stake);
  const payout = parseMoney(r.potentialPayout);
  const liability = payout > stake ? payout - stake : 0n;

  // Lock the wallet row: serialises every money decision for this player
  // (reserve, debit, cancel and settle all take this lock first).
  const { rows } = await client.query<PlayerRow>(
    'SELECT currency, available, reserved FROM players WHERE id = $1 FOR UPDATE',
    [r.playerId],
  );
  const player = rows[0];
  if (!player) return rejected(r, 'UNKNOWN_PLAYER', `Player ${r.playerId} does not exist`);

  // Checked under the player lock so a concurrent cancel cannot slip in between.
  const tombstone = await client.query('SELECT 1 FROM cancel_tombstones WHERE reserve_id = $1', [
    r.reserveId,
  ]);

  const balance = { available: player.available, reserved: player.reserved };
  const reject = async (code: string, reason: string): Promise<Outcome> => {
    await insertBet(client, r, liability, 'REJECTED', code);
    return rejected(r, code, reason, balance);
  };

  if (tombstone.rowCount !== 0) {
    return reject('CANCELLED_BEFORE_RESERVE', 'A cancel for this reserveId was already received');
  }
  if (player.currency !== r.currency) {
    return reject('CURRENCY_MISMATCH', `Wallet currency is ${player.currency}`);
  }
  const expected = computePayout(
    stake,
    r.selections.map((s) => parseOdds(s.odds)),
  );
  const tolerance = BigInt(r.selections.length); // one cent of rounding per multiplication
  const diff = payout > expected ? payout - expected : expected - payout;
  if (diff > tolerance) {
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

  await insertBet(client, r, liability, 'RESERVED', null);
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
    },
  };
}

async function insertBet(
  client: pg.PoolClient,
  r: ReserveRequest,
  liability: bigint,
  status: 'RESERVED' | 'REJECTED',
  reasonCode: string | null,
): Promise<void> {
  await client.query(
    `INSERT INTO bets (reserve_id, player_id, currency, stake, potential_payout, liability, status,
                       selections, reason_code, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,
             CASE WHEN $7 = 'RESERVED' THEN now() + make_interval(secs => $10) END)`,
    [
      r.reserveId,
      r.playerId,
      r.currency,
      r.stake,
      r.potentialPayout,
      formatMoney(liability),
      status,
      JSON.stringify(r.selections),
      reasonCode,
      DEFAULT_TTL_SEC,
    ],
  );
}

function rejected(
  r: ReserveRequest,
  reasonCode: string,
  reason: string,
  balance?: { available: string; reserved: string },
): Outcome {
  return {
    httpStatus: 200,
    body: {
      reserveId: r.reserveId,
      status: 'REJECTED',
      reasonCode,
      reason,
      ...(balance ? { balance } : {}),
    },
  };
}
