import { formatMoney, type Cents, type Selection } from '@gannar/core';
import type pg from 'pg';

export type ExposureScope = 'event' | 'market' | 'global';
export const GLOBAL_KEY = 'house';

export interface ExposureTarget {
  scope: ExposureScope;
  key: string;
  limit: Cents;
}

export interface ExposureClaim {
  scope: ExposureScope;
  key: string;
  shard: number;
  amount: string;
}

export type ClaimResult =
  | { ok: true; claims: ExposureClaim[] }
  | { ok: false; scope: ExposureScope; key: string; limit: string; perShardCap: string };

/**
 * Scopes touched by a bet, in the canonical lock order used everywhere:
 * events (sorted), markets (sorted), global. A fixed order means no lock cycles -> no deadlocks.
 */
export function exposureTargets(
  selections: readonly Selection[],
  limits: { event: Cents; market: Cents; global: Cents },
): ExposureTarget[] {
  const events = [...new Set(selections.map((s) => s.eventId))].sort();
  const markets = [...new Set(selections.map((s) => `${s.eventId}|${s.market}`))].sort();
  return [
    ...events.map((key) => ({ scope: 'event' as const, key, limit: limits.event })),
    ...markets.map((key) => ({ scope: 'market' as const, key, limit: limits.market })),
    { scope: 'global', key: GLOBAL_KEY, limit: limits.global },
  ];
}

/** Hash of the player id -> preferred shard, so one player's bets tend to share a row. */
export function preferredShard(playerId: string, shards: number): number {
  let h = 0;
  for (let i = 0; i < playerId.length; i++) h = (h * 31 + playerId.charCodeAt(i)) | 0;
  return Math.abs(h) % shards;
}

const known = new Set<string>();

/**
 * Creates the shard rows of new scopes, outside the bet transaction (autocommit), so the
 * first bets on a new event do not serialise on uncommitted inserts. Cached per process.
 */
export async function ensureShards(
  pool: pg.Pool,
  targets: readonly ExposureTarget[],
  shards: number,
): Promise<void> {
  const missing = targets.filter((t) => !known.has(`${t.scope}|${t.key}|${String(shards)}`));
  if (missing.length === 0) return;
  await pool.query(
    `INSERT INTO exposure_shards (scope, scope_key, shard)
     SELECT t.scope, t.key, s FROM unnest($1::text[], $2::text[]) AS t(scope, key),
            generate_series(0, $3::int - 1) AS s
     ON CONFLICT DO NOTHING`,
    [missing.map((t) => t.scope), missing.map((t) => t.key), shards],
  );
  for (const t of missing) known.add(`${t.scope}|${t.key}|${String(shards)}`);
}

/** Current (non-locking) exposure per scope key, used as an input signal for the score. */
export async function readExposure(
  client: pg.PoolClient,
  targets: readonly ExposureTarget[],
): Promise<Map<string, Cents>> {
  const { rows } = await client.query<{ scope: string; scope_key: string; cents: string }>(
    `SELECT scope, scope_key, (SUM(used) * 100)::bigint::text AS cents
       FROM exposure_shards
      WHERE (scope, scope_key) IN (SELECT * FROM unnest($1::text[], $2::text[]))
      GROUP BY scope, scope_key`,
    [targets.map((t) => t.scope), targets.map((t) => t.key)],
  );
  return new Map(rows.map((r) => [`${r.scope}|${r.scope_key}`, BigInt(r.cents)]));
}

/**
 * Atomically adds `amount` to one shard of every target, or fails without side effects
 * (the caller rolls back to a savepoint). Each shard holds at most limit / shards, so the
 * sum of all shards can never exceed the limit, even with concurrent transactions.
 * Throughput: concurrent bets on the same event spread over N rows instead of one hot row.
 */
export async function claimExposure(
  client: pg.PoolClient,
  targets: readonly ExposureTarget[],
  amount: Cents,
  shards: number,
  preferred: number,
): Promise<ClaimResult> {
  const claims: ExposureClaim[] = [];
  const amountText = formatMoney(amount);
  for (const t of targets) {
    const cap = formatMoney(t.limit / BigInt(shards));
    // Fast path: one free shard with room, only while every shard is within its cap
    // (then Σ used <= shards x cap <= limit). Never waits, so it cannot deadlock.
    const shard = await trySkipLocked(client, t, amountText, cap, preferred);
    if (shard !== undefined) {
      claims.push({ scope: t.scope, key: t.key, shard, amount: amountText });
      continue;
    }
    // Slow path: lock ALL shards of the scope (ascending) and check the exact total.
    // Deadlock freedom: a transaction only ever WAITS for locks greater, in the total order
    // (scope position, shard), than every lock it already holds.
    const split = await claimWithAllShards(client, t, amount, parseCap(t.limit, shards));
    if (!split) {
      return {
        ok: false,
        scope: t.scope,
        key: t.key,
        limit: formatMoney(t.limit),
        perShardCap: cap,
      };
    }
    claims.push(...split);
  }
  return { ok: true, claims };
}

function parseCap(limit: Cents, shards: number): Cents {
  return limit / BigInt(shards);
}

async function trySkipLocked(
  client: pg.PoolClient,
  t: ExposureTarget,
  amount: string,
  cap: string,
  preferred: number,
): Promise<number | undefined> {
  // The shard is picked by an uncorrelated SCALAR subquery: Postgres runs it once (InitPlan).
  // A `FROM (subquery)` join may be re-scanned per row and update several shards at once.
  const { rows } = await client.query<{ shard: number }>(
    `UPDATE exposure_shards SET used = used + $3
      WHERE scope = $1 AND scope_key = $2 AND used + $3 <= $4
        AND shard = (SELECT shard FROM exposure_shards
                      WHERE scope = $1 AND scope_key = $2 AND used + $3 <= $4
                        AND NOT EXISTS (SELECT 1 FROM exposure_shards o
                                         WHERE o.scope = $1 AND o.scope_key = $2 AND o.used > $4)
                      ORDER BY (shard = $5) DESC, shard
                      LIMIT 1
                      FOR UPDATE SKIP LOCKED)
      RETURNING shard`,
    [t.scope, t.key, amount, cap, preferred],
  );
  if (rows.length > 1) {
    // Defensive: never record fewer claims than were applied. Aborts the whole transaction.
    throw new Error(`exposure claim touched ${String(rows.length)} shards of ${t.scope}:${t.key}`);
  }
  return rows[0]?.shard;
}

/**
 * Exact check under a lock on every shard of the scope: accepts iff Σ used + amount <= limit,
 * spreading the amount over the shards' free room (so large bets are not lost to
 * fragmentation). Any remainder lands on the first shard, which leaves the scope "unbalanced"
 * and forces later bets through this exact path until releases bring it back under the caps.
 */
async function claimWithAllShards(
  client: pg.PoolClient,
  t: ExposureTarget,
  amount: Cents,
  cap: Cents,
): Promise<ExposureClaim[] | undefined> {
  const { rows } = await client.query<{ shard: number; cents: string }>(
    `SELECT shard, (used * 100)::bigint::text AS cents FROM exposure_shards
      WHERE scope = $1 AND scope_key = $2
      ORDER BY shard
      FOR UPDATE`,
    [t.scope, t.key],
  );
  const used = rows.map((r) => ({ shard: r.shard, cents: BigInt(r.cents) }));
  const total = used.reduce((a, r) => a + r.cents, 0n);
  if (used.length === 0 || total + amount > t.limit) return undefined;

  const parts: { shard: number; cents: Cents }[] = [];
  let remaining = amount;
  for (const r of used) {
    if (remaining === 0n) break;
    const room = cap - r.cents;
    if (room <= 0n) continue;
    const take = room < remaining ? room : remaining;
    parts.push({ shard: r.shard, cents: take });
    remaining -= take;
  }
  if (remaining > 0n) {
    const first = used[0]?.shard ?? 0;
    const existing = parts.find((p) => p.shard === first);
    if (existing) existing.cents += remaining;
    else parts.unshift({ shard: first, cents: remaining });
  }
  parts.sort((a, b) => a.shard - b.shard);
  for (const p of parts) {
    await client.query(
      `UPDATE exposure_shards SET used = used + $4 WHERE scope = $1 AND scope_key = $2 AND shard = $3`,
      [t.scope, t.key, p.shard, formatMoney(p.cents)],
    );
  }
  return parts.map((p) => ({
    scope: t.scope,
    key: t.key,
    shard: p.shard,
    amount: formatMoney(p.cents),
  }));
}

/** Releases previously claimed exposure (cancel, settle, expiry), in the same lock order. */
export async function releaseExposure(
  client: pg.PoolClient,
  claims: readonly ExposureClaim[],
): Promise<void> {
  for (const c of claims) {
    await client.query(
      `UPDATE exposure_shards SET used = used - $4
        WHERE scope = $1 AND scope_key = $2 AND shard = $3`,
      [c.scope, c.key, c.shard, c.amount],
    );
  }
}
