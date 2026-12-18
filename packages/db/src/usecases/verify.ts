import type pg from 'pg';

export interface Violation {
  type: string;
  playerId?: string;
  reserveId?: string;
  detail: string;
}

export interface LedgerReport {
  ok: boolean;
  violations: Violation[];
}

/**
 * Independent audit of the money invariants, recomputed from the immutable ledger:
 *  - balances are never negative,
 *  - each wallet equals what its ledger entries add up to,
 *  - no reserve has the same kind of movement twice (no double charge / payout),
 *  - reserved money and open liability match the open bets,
 *  - exposure counters equal the claims of the open bets.
 * Used by the integration tests and after every load test.
 */
export async function verifyLedger(pool: pg.Pool): Promise<LedgerReport> {
  const violations: Violation[] = [];

  const negative = await pool.query<{ id: string; available: string; reserved: string }>(
    `SELECT id, available, reserved FROM players WHERE available < 0 OR reserved < 0`,
  );
  for (const r of negative.rows) {
    violations.push({
      type: 'NEGATIVE_BALANCE',
      playerId: r.id,
      detail: `available=${r.available} reserved=${r.reserved}`,
    });
  }

  const mismatch = await pool.query<{
    id: string;
    available: string;
    reserved: string;
    exp_available: string;
    exp_reserved: string;
  }>(
    `WITH l AS (
       SELECT player_id,
         COALESCE(SUM(amount) FILTER (WHERE kind IN ('DEPOSIT','RESERVE_RELEASE','REFUND','PAYOUT')), 0)
           - COALESCE(SUM(amount) FILTER (WHERE kind = 'RESERVE'), 0) AS exp_available,
         COALESCE(SUM(amount) FILTER (WHERE kind = 'RESERVE'), 0)
           - COALESCE(SUM(amount) FILTER (WHERE kind IN ('RESERVE_RELEASE','DEBIT')), 0) AS exp_reserved
       FROM ledger_entries GROUP BY player_id)
     SELECT p.id, p.available, p.reserved,
            COALESCE(l.exp_available, 0) AS exp_available, COALESCE(l.exp_reserved, 0) AS exp_reserved
       FROM players p LEFT JOIN l ON l.player_id = p.id
      WHERE p.available <> COALESCE(l.exp_available, 0) OR p.reserved <> COALESCE(l.exp_reserved, 0)`,
  );
  for (const r of mismatch.rows) {
    violations.push({
      type: 'BALANCE_MISMATCH',
      playerId: r.id,
      detail: `wallet ${r.available}/${r.reserved} vs ledger ${r.exp_available}/${r.exp_reserved}`,
    });
  }

  const dup = await pool.query<{ reserve_id: string; kind: string; n: string }>(
    `SELECT reserve_id, kind, COUNT(*) AS n FROM ledger_entries
      WHERE reserve_id IS NOT NULL GROUP BY reserve_id, kind HAVING COUNT(*) > 1`,
  );
  for (const r of dup.rows) {
    violations.push({
      type: 'DUPLICATE_MOVEMENT',
      reserveId: r.reserve_id,
      detail: `${r.kind} x${r.n}`,
    });
  }

  const open = await pool.query<{ id: string; detail: string }>(
    `WITH b AS (
       SELECT player_id,
         COALESCE(SUM(stake) FILTER (WHERE status = 'RESERVED'), 0) AS reserved,
         COALESCE(SUM(liability) FILTER (WHERE status IN ('RESERVED','DEBITED')), 0) AS liability
       FROM bets GROUP BY player_id)
     SELECT p.id,
            format('reserved %s vs open bets %s, liability %s vs open bets %s',
                   p.reserved, COALESCE(b.reserved,0), p.open_liability, COALESCE(b.liability,0)) AS detail
       FROM players p LEFT JOIN b ON b.player_id = p.id
      WHERE p.reserved <> COALESCE(b.reserved, 0) OR p.open_liability <> COALESCE(b.liability, 0)`,
  );
  for (const r of open.rows) {
    violations.push({ type: 'OPEN_BETS_MISMATCH', playerId: r.id, detail: r.detail });
  }

  const exposure = await pool.query<{ scope: string; scope_key: string; detail: string }>(
    `WITH claims AS (
       SELECT c->>'scope' AS scope, c->>'key' AS scope_key, SUM((c->>'amount')::numeric) AS claimed
         FROM bets, jsonb_array_elements(exposure_claims) c
        WHERE status IN ('RESERVED','DEBITED')
        GROUP BY 1, 2),
     shards AS (
       SELECT scope, scope_key, SUM(used) AS used FROM exposure_shards GROUP BY 1, 2)
     SELECT COALESCE(s.scope, c.scope) AS scope, COALESCE(s.scope_key, c.scope_key) AS scope_key,
            format('shards %s vs open bet claims %s', COALESCE(s.used,0), COALESCE(c.claimed,0)) AS detail
       FROM shards s FULL JOIN claims c ON c.scope = s.scope AND c.scope_key = s.scope_key
      WHERE COALESCE(s.used, 0) <> COALESCE(c.claimed, 0)`,
  );
  for (const r of exposure.rows) {
    violations.push({
      type: 'EXPOSURE_MISMATCH',
      detail: `${r.scope}:${r.scope_key} ${r.detail}`,
    });
  }

  return { ok: violations.length === 0, violations };
}
