import { withPlayerGate } from '../player-gate';
import {
  parseMoney,
  settleRequestSchema,
  transition,
  type BetStatus,
  type SettleRequest,
} from '@gannar/core';
import type pg from 'pg';
import { lockBet, lockPlayer } from '../bets';
import { releaseExposure } from '../exposure';
import { runIdempotent, validationError, type OperationResult, type Outcome } from '../idempotency';
import { withTransaction } from '../tx';

export type SettlementStatus = 'PENDING' | 'WAITING_DEBIT' | 'DONE' | 'FAILED' | 'DISCARDED';

/**
 * Receives a result. It is only stored (durably, idempotently) before answering 202:
 * money moves later in processSettlement, so a crash after the ACK never loses a result and
 * a result that arrives before its debit can wait.
 */
export async function settle(pool: pg.Pool, raw: unknown): Promise<OperationResult> {
  const parsed = settleRequestSchema.safeParse(raw);
  if (!parsed.success) return validationError(parsed.error.issues);
  const s = parsed.data;
  return runIdempotent(
    pool,
    { key: `settle:${s.reserveId}`, operation: 'settle', reserveId: s.reserveId, payload: s },
    (client) => store(client, s),
  );
}

async function store(client: pg.PoolClient, s: SettleRequest): Promise<Outcome> {
  await client.query(
    `INSERT INTO settlement_inbox (reserve_id, player_id, result, payout)
     VALUES ($1, $2, $3, $4)`,
    [s.reserveId, s.playerId, s.result, s.payout ?? '0'],
  );
  return { httpStatus: 202, body: { reserveId: s.reserveId, status: 'RECEIVED' } };
}

interface InboxRow {
  player_id: string;
  result: 'WON' | 'LOST';
  payout: string;
  status: SettlementStatus;
  attempts: number;
}

/** A result whose reserve never arrives is moved to FAILED (dead letter) after this many tries. */
export const MAX_SETTLEMENT_ATTEMPTS = 20;

/** Retry delay grows 1, 2, 4 … s, capped at 60 s. */
const BACKOFF = `now() + make_interval(secs => least(60, power(2, attempts)))`;

/**
 * Applies one stored result. Safe to call any number of times, concurrently, from the web
 * process (right after settle/debit) or from the worker: the inbox row status is re-checked
 * under lock, so the money moves at most once. Lock order: player -> bet -> inbox row.
 */
export async function processSettlement(
  pool: pg.Pool,
  reserveId: string,
): Promise<{ status: SettlementStatus | 'NOT_FOUND'; detail?: string }> {
  const peek = await pool.query<{ player_id: string }>(
    'SELECT player_id FROM settlement_inbox WHERE reserve_id = $1',
    [reserveId],
  );
  const playerId = peek.rows[0]?.player_id;
  if (!playerId) return { status: 'NOT_FOUND' };

  return withPlayerGate(playerId, () =>
    withTransaction(pool, async (client) => {
      const wallet = await lockPlayer(client, playerId);
      const bet = wallet ? await lockBet(client, reserveId) : undefined;
      const { rows } = await client.query<InboxRow>(
        `SELECT player_id, result, payout, status, attempts FROM settlement_inbox
        WHERE reserve_id = $1 FOR UPDATE`,
        [reserveId],
      );
      const row = rows[0];
      if (!row) return { status: 'NOT_FOUND' as const };
      if (row.status !== 'PENDING' && row.status !== 'WAITING_DEBIT') return { status: row.status };

      const finish = async (status: SettlementStatus, error: string | null) => {
        await client.query(
          `UPDATE settlement_inbox
            SET status = $2, last_error = $3, attempts = attempts + 1,
                processed_at = CASE WHEN $2 IN ('DONE','FAILED','DISCARDED') THEN now() END,
                next_attempt_at = CASE WHEN $2 IN ('PENDING','WAITING_DEBIT') THEN ${BACKOFF}
                                       ELSE next_attempt_at END,
                lease_owner = NULL, lease_until = NULL
          WHERE reserve_id = $1`,
          [reserveId, status, error],
        );
        return error ? { status, detail: error } : { status };
      };

      if (!bet) {
        const reason = 'UNKNOWN_RESERVE: the reserve has not been received';
        return row.attempts + 1 >= MAX_SETTLEMENT_ATTEMPTS
          ? finish('FAILED', `${reason} after ${String(MAX_SETTLEMENT_ATTEMPTS)} attempts`)
          : finish('PENDING', reason);
      }
      if (bet.playerId !== row.player_id) {
        return finish('FAILED', `PLAYER_MISMATCH: bet belongs to ${bet.playerId}`);
      }
      const t = transition(bet.status, row.result === 'WON' ? 'SETTLE_WON' : 'SETTLE_LOST');
      if (!t.ok && t.reason === 'AWAITING_DEBIT') {
        return finish('WAITING_DEBIT', 'AWAITING_DEBIT: the charge is not confirmed yet');
      }
      if (!t.ok) return finish('DISCARDED', `INVALID_TRANSITION: bet is ${bet.status}`);
      if (row.result === 'WON' && parseMoney(row.payout) > parseMoney(bet.potentialPayout)) {
        return finish(
          'FAILED',
          `PAYOUT_EXCEEDS_POTENTIAL: ${row.payout} > accepted ${bet.potentialPayout}`,
        );
      }

      await releaseExposure(client, bet.exposureClaims);
      await applySettlement(client, {
        playerId: bet.playerId,
        reserveId,
        kind: row.result === 'WON' ? 'PAYOUT' : 'SETTLE_LOSS',
        payout: row.result === 'WON' ? row.payout : '0',
        liabilityRelease: bet.liability,
        betStatus: t.next,
      });
      return { status: 'DONE' as const };
    }),
  );
}

/**
 * Every effect of a settlement in ONE statement: wallet, ledger entry, bet status and inbox row.
 * The worker's throughput is bound by round trips, not by the database, so the four writes travel
 * together. All four rows are already locked by this transaction (player -> bet -> inbox row), so
 * this adds no lock and cannot change the lock order. The ledger's unique key still forbids a
 * second movement.
 */
async function applySettlement(
  client: pg.PoolClient,
  s: {
    playerId: string;
    reserveId: string;
    kind: 'PAYOUT' | 'SETTLE_LOSS';
    payout: string;
    liabilityRelease: string;
    betStatus: BetStatus;
  },
): Promise<void> {
  const { rows } = await client.query<{
    wallets: number;
    entries: number;
    bets: number;
    inbox: number;
  }>(
    `WITH wallet AS (
       UPDATE players
          SET available = available + $3, open_liability = open_liability - $4, updated_at = now()
        WHERE id = $1
        RETURNING available, reserved),
     entry AS (
       INSERT INTO ledger_entries
              (player_id, reserve_id, kind, amount, available_after, reserved_after, idempotency_key)
       SELECT $1, $2, $5, $3, available, reserved, $6 FROM wallet
       RETURNING 1),
     bet AS (
       UPDATE bets SET status = $7, payout = $3, updated_at = now()
        WHERE reserve_id = $2
        RETURNING 1),
     inbox AS (
       UPDATE settlement_inbox
          SET status = 'DONE', last_error = NULL, attempts = attempts + 1, processed_at = now(),
              lease_owner = NULL, lease_until = NULL
        WHERE reserve_id = $2
        RETURNING 1)
     SELECT (SELECT count(*) FROM wallet)::int AS wallets,
            (SELECT count(*) FROM entry)::int AS entries,
            (SELECT count(*) FROM bet)::int AS bets,
            (SELECT count(*) FROM inbox)::int AS inbox`,
    [
      s.playerId,
      s.reserveId,
      s.payout,
      s.liabilityRelease,
      s.kind,
      `${s.kind.toLowerCase()}:${s.reserveId}`,
      s.betStatus,
    ],
  );
  const r = rows[0];
  if (r?.wallets !== 1 || r.entries !== 1 || r.bets !== 1 || r.inbox !== 1) {
    // Rows locked above cannot vanish; if they did, abort rather than settle partially.
    throw new Error(`settlement of ${s.reserveId} touched ${JSON.stringify(r)}`);
  }
}
