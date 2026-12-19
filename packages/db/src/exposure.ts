import { formatMoney, type Cents, type Selection } from '@gannar/core';
import type pg from 'pg';

export type ExposureScope = 'event' | 'market' | 'global';
export const GLOBAL_KEY = 'house';

export interface ExposureTarget {
  scope: ExposureScope;
  key: string;
  limit: Cents;
  /** Shard rows of this scope (fixed for the life of the database). */
  shards: number;
}

export interface ExposureClaim {
  scope: ExposureScope;
  key: string;
  shard: number;
  amount: string;
}

export type ClaimResult =
  | { ok: true; claims: ExposureClaim[] }
  | { ok: false; scope: ExposureScope; key: string; limit: string; perShardCap: string }
  /** Every shard with room stayed locked past the deadline: transient, the caller retries. */
  | { ok: false; busy: true; scope: ExposureScope; key: string };

/**
 * Scopes touched by a bet, in the canonical lock order used everywhere:
 * events (sorted), markets (sorted), global. A fixed order means no lock cycles -> no deadlocks.
 */
export function exposureTargets(
  selections: readonly Selection[],
  limits: { event: Cents; market: Cents; global: Cents },
  shards: (scope: ExposureScope) => number,
): ExposureTarget[] {
  const events = [...new Set(selections.map((s) => s.eventId))].sort();
  const markets = [...new Set(selections.map((s) => `${s.eventId}|${s.market}`))].sort();
  const target = (scope: ExposureScope, key: string, limit: Cents): ExposureTarget => ({
    scope,
    key,
    limit,
    shards: shards(scope),
  });
  return [
    ...events.map((key) => target('event', key, limits.event)),
    ...markets.map((key) => target('market', key, limits.market)),
    target('global', GLOBAL_KEY, limits.global),
  ];
}

/** How long a claim keeps retrying while every shard with room is locked (then transient). */
const BUSY_DEADLINE_MS = 2_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Non-negative hash of the player id. A claim prefers shard `hash mod shards` of each scope, so
 * one player's bets tend to share a row.
 */
export function playerShardHash(playerId: string): number {
  let h = 0;
  for (let i = 0; i < playerId.length; i++) h = (h * 31 + playerId.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** Scopes whose shard rows exist, per pool (a pool is one database). */
const knownByPool = new WeakMap<pg.Pool, Set<string>>();

/**
 * Creates the shard rows of new scopes, outside the bet transaction (autocommit), so the
 * first bets on a new event do not serialise on uncommitted inserts. Cached per pool.
 */
export async function ensureShards(
  pool: pg.Pool,
  targets: readonly ExposureTarget[],
): Promise<void> {
  let known = knownByPool.get(pool);
  if (!known) {
    known = new Set<string>();
    knownByPool.set(pool, known);
  }
  const seen = known;
  const id = (t: ExposureTarget) => `${t.scope}|${t.key}|${String(t.shards)}`;
  const missing = targets.filter((t) => !seen.has(id(t)));
  if (missing.length === 0) return;
  await pool.query(
    `INSERT INTO exposure_shards (scope, scope_key, shard)
     SELECT t.scope, t.key, s FROM unnest($1::text[], $2::text[], $3::int[]) AS t(scope, key, n),
            generate_series(0, t.n - 1) AS s
     ON CONFLICT DO NOTHING`,
    [missing.map((t) => t.scope), missing.map((t) => t.key), missing.map((t) => t.shards)],
  );
  for (const t of missing) seen.add(id(t));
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
  /** From playerShardHash: the preferred shard of each scope is `preferred mod its shards`. */
  preferred: number,
  opts: { busyDeadlineMs?: number } = {},
): Promise<ClaimResult> {
  const started = performance.now();
  const deadline = opts.busyDeadlineMs ?? BUSY_DEADLINE_MS;
  const amountText = formatMoney(amount);
  const capOf = (t: ExposureTarget) => formatMoney(t.limit / BigInt(t.shards));
  const full = (t: ExposureTarget): ClaimResult => ({
    ok: false,
    scope: t.scope,
    key: t.key,
    limit: formatMoney(t.limit),
    perShardCap: capOf(t),
  });
  // Scopes (by index) that must use the exact path: no shard has room but the total fits.
  const exact = new Set<number>();

  // A failed fast-path attempt can leave a shard locked WITHOUT claiming it: the SKIP LOCKED
  // subquery locks the newest row version, the UPDATE re-checks it and may find it full. That
  // stray lock would break the ascending order of a later exact path and deadlock. So every
  // round runs in a savepoint; any miss rolls back to it (releasing strays and partial claims)
  // and the round restarts from the first scope.
  await client.query('SAVEPOINT exposure_claim');
  for (let round = 0; ; round++) {
    const claims: ExposureClaim[] = [];
    let miss: { index: number; kind: 'busy' | 'fragmented' } | undefined;
    for (const [index, t] of targets.entries()) {
      if (exact.has(index)) {
        // Exact path: lock ALL shards of the scope (ascending) and check the exact total.
        // Deadlock freedom: a transaction only ever WAITS for locks greater, in the total
        // order (scope position, shard), than every lock it already holds.
        const split = await claimWithAllShards(client, t, amount, t.limit / BigInt(t.shards));
        if (!split) return full(t);
        claims.push(...split);
        continue;
      }
      // Fast path: one free shard with room, only while every shard is within its cap
      // (then Σ used <= shards x cap <= limit). Never waits for a lock.
      const r = await trySkipLocked(client, t, amountText, capOf(t), preferred % t.shards);
      if (r.shard !== undefined) {
        claims.push({ scope: t.scope, key: t.key, shard: r.shard, amount: amountText });
        continue;
      }
      // A scope at its limit is rejected from the snapshot, without locking its shards: else
      // every bet on a full market would serialise there while holding its player's row.
      // May reject a bet that a concurrent release would have let in; never accepts too much.
      if (r.totalCents + amount > t.limit) return full(t);
      miss = { index, kind: r.hasRoom ? 'busy' : 'fragmented' };
      break;
    }
    if (!miss) return { ok: true, claims };

    await client.query('ROLLBACK TO SAVEPOINT exposure_claim');
    if (miss.kind === 'fragmented') {
      exact.add(miss.index);
      continue;
    }
    // Busy: every shard with room is locked by in-flight bets. Never escalate to locking the
    // whole scope (one such transaction makes the others miss too and the global scope turns
    // into a queue); retry without waiting for locks, then give up as transient.
    const t = targets[miss.index];
    if (!t || performance.now() - started > deadline) {
      return { ok: false, busy: true, scope: t?.scope ?? 'global', key: t?.key ?? GLOBAL_KEY };
    }
    await sleep(Math.min(2 ** round, 32));
  }
}

async function trySkipLocked(
  client: pg.PoolClient,
  t: ExposureTarget,
  amount: string,
  cap: string,
  preferred: number,
): Promise<{ shard: number | undefined; hasRoom: boolean; totalCents: bigint }> {
  // The shard is picked by an uncorrelated SCALAR subquery: Postgres runs it once (InitPlan).
  // A `FROM (subquery)` join may be re-scanned per row and update several shards at once.
  // `has_room` (statement snapshot, no locks) tells "busy" from "full" when no shard was taken.
  const { rows } = await client.query<{ shards: number[]; has_room: boolean; total: string }>(
    `WITH claimed AS (
       UPDATE exposure_shards SET used = used + $3
        WHERE scope = $1 AND scope_key = $2 AND used + $3 <= $4
          AND shard = (SELECT shard FROM exposure_shards
                        WHERE scope = $1 AND scope_key = $2 AND used + $3 <= $4
                          AND NOT EXISTS (SELECT 1 FROM exposure_shards o
                                           WHERE o.scope = $1 AND o.scope_key = $2 AND o.used > $4)
                        ORDER BY (shard = $5) DESC, shard
                        LIMIT 1
                        FOR UPDATE SKIP LOCKED)
        RETURNING shard)
     SELECT ARRAY(SELECT shard FROM claimed) AS shards,
            EXISTS (SELECT 1 FROM exposure_shards
                     WHERE scope = $1 AND scope_key = $2 AND used + $3 <= $4
                       AND NOT EXISTS (SELECT 1 FROM exposure_shards o
                                        WHERE o.scope = $1 AND o.scope_key = $2 AND o.used > $4)
                   ) AS has_room,
            (SELECT (COALESCE(SUM(used), 0) * 100)::bigint::text FROM exposure_shards
              WHERE scope = $1 AND scope_key = $2) AS total`,
    [t.scope, t.key, amount, cap, preferred],
  );
  const shards = rows[0]?.shards ?? [];
  if (shards.length > 1) {
    // Defensive: never record fewer claims than were applied. Aborts the whole transaction.
    throw new Error(
      `exposure claim touched ${String(shards.length)} shards of ${t.scope}:${t.key}`,
    );
  }
  return {
    shard: shards[0],
    hasRoom: rows[0]?.has_room ?? false,
    totalCents: BigInt(rows[0]?.total ?? '0'),
  };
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
