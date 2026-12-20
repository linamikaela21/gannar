import { transition } from '@gannar/core';
import type pg from 'pg';
import { applyMovement, lockBet, lockPlayer, setBetStatus } from './bets';
import { settleDemoMatches } from './demo-matches';
import { releaseExposure } from './exposure';
import { withTransaction } from './tx';
import { processSettlement } from './usecases/settle';

export interface TickResult {
  claimed: number;
  done: number;
  waiting: number;
  failed: number;
  discarded: number;
  errors: number;
  expired: number;
}

/**
 * Leases a batch of due settlements to `owner` (FOR UPDATE SKIP LOCKED: concurrent workers get
 * disjoint batches). A lease only prevents duplicate WORK; correctness never depends on it,
 * because processSettlement re-checks the status under lock. If the owner dies, the lease
 * expires and any other worker picks the rows up again.
 */
export async function claimSettlements(
  pool: pg.Pool,
  owner: string,
  opts: { limit: number; leaseSec: number },
): Promise<string[]> {
  const { rows } = await pool.query<{ reserve_id: string }>(
    `UPDATE settlement_inbox
        SET lease_owner = $1, lease_until = now() + make_interval(secs => $3)
      WHERE id IN (
        SELECT id FROM settlement_inbox
         WHERE status IN ('PENDING','WAITING_DEBIT')
           AND next_attempt_at <= now()
           AND (lease_until IS NULL OR lease_until < now())
         ORDER BY next_attempt_at
         LIMIT $2
         FOR UPDATE SKIP LOCKED)
      RETURNING reserve_id`,
    [owner, opts.limit, opts.leaseSec],
  );
  return rows.map((r) => r.reserve_id);
}

/** Unexpected processing error: keep the row, record why, retry later with backoff. */
async function recordError(pool: pg.Pool, reserveId: string, err: unknown): Promise<void> {
  const message = err instanceof Error ? err.message : String(err);
  await pool.query(
    `UPDATE settlement_inbox
        SET attempts = attempts + 1, last_error = $2, lease_owner = NULL, lease_until = NULL,
            next_attempt_at = now() + make_interval(secs => least(60, power(2, attempts)))
      WHERE reserve_id = $1 AND status IN ('PENDING','WAITING_DEBIT')`,
    [reserveId, `ERROR: ${message.slice(0, 500)}`],
  );
}

/**
 * Releases reserves that were neither debited nor cancelled before expires_at
 * (RESERVED -> CANCELLED with RESERVE_RELEASE). Same lock order as every other operation.
 */
export async function expireReservations(
  pool: pg.Pool,
  opts: { limit: number; concurrency?: number },
): Promise<number> {
  const { rows } = await pool.query<{ reserve_id: string; player_id: string }>(
    `SELECT reserve_id, player_id FROM bets
      WHERE status = 'RESERVED' AND expires_at < now()
      ORDER BY expires_at LIMIT $1`,
    [opts.limit],
  );
  const results = await mapLimit(rows, opts.concurrency ?? 5, (row) =>
    withTransaction(pool, async (client) => {
      const wallet = await lockPlayer(client, row.player_id);
      const bet = wallet ? await lockBet(client, row.reserve_id) : undefined;
      if (!bet || !transition(bet.status, 'EXPIRE').ok) return false; // debited/cancelled meanwhile
      const due = await client.query(
        'SELECT 1 FROM bets WHERE reserve_id = $1 AND expires_at < now()',
        [row.reserve_id],
      );
      if (due.rowCount === 0) return false;
      await applyMovement(client, {
        playerId: bet.playerId,
        reserveId: bet.reserveId,
        kind: 'RESERVE_RELEASE',
        amount: bet.stake,
        availableDelta: bet.stake,
        reservedDelta: `-${bet.stake}`,
        liabilityRelease: bet.liability,
      });
      await releaseExposure(client, bet.exposureClaims);
      await setBetStatus(client, bet.reserveId, 'CANCELLED');
      await client.query(`UPDATE bets SET reason_code = 'EXPIRED' WHERE reserve_id = $1`, [
        bet.reserveId,
      ]);
      // A result waiting for this debit will now be discarded with its reason.
      await client.query(
        `UPDATE settlement_inbox SET status = 'PENDING', next_attempt_at = now()
          WHERE reserve_id = $1 AND status = 'WAITING_DEBIT'`,
        [bet.reserveId],
      );
      return true;
    }),
  );
  return results.filter(Boolean).length;
}

/**
 * One unit of worker work: settle the demo matches that ended (their results enter the inbox),
 * then a leased batch of settlements, then expirations.
 */
export async function runWorkerTick(
  pool: pg.Pool,
  opts: { owner: string; batch: number; leaseSec: number; concurrency: number },
): Promise<TickResult> {
  // The player demo must never hold up provider settlements: a failure here is counted and
  // retried on the next tick.
  const demoFailed = await settleDemoMatches(pool, new Date(), { limit: opts.batch }).then(
    () => false,
    () => true,
  );
  const ids = await claimSettlements(pool, opts.owner, {
    limit: opts.batch,
    leaseSec: opts.leaseSec,
  });
  const result: TickResult = {
    claimed: ids.length,
    done: 0,
    waiting: 0,
    failed: 0,
    discarded: 0,
    errors: demoFailed ? 1 : 0,
    expired: 0,
  };
  await mapLimit(ids, opts.concurrency, async (id) => {
    try {
      const r = await processSettlement(pool, id);
      if (r.status === 'DONE') result.done++;
      else if (r.status === 'WAITING_DEBIT' || r.status === 'PENDING') result.waiting++;
      else if (r.status === 'FAILED') result.failed++;
      else if (r.status === 'DISCARDED') result.discarded++;
    } catch (err) {
      result.errors++;
      await recordError(pool, id, err);
    }
  });
  result.expired = await expireReservations(pool, { limit: opts.batch });
  return result;
}

/** Runs `fn` over `items` with at most `limit` in flight. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  });
  await Promise.all(workers);
  return out;
}
