import type pg from 'pg';

export interface RateLimitRule {
  /** What is limited and for whom, e.g. `player-create:203.0.113.7`. */
  bucket: string;
  /** Hits allowed per window. */
  limit: number;
  windowSeconds: number;
}

export interface RateLimitResult {
  allowed: boolean;
  /** Seconds until the current window closes (for the Retry-After header). */
  retryAfterSeconds: number;
}

/** Share of calls that also prune windows older than a day (keeps the table small). */
const PRUNE_RATE = 0.01;

/**
 * Counts one hit in the current fixed window and says whether it is within the limit. One
 * atomic upsert, so concurrent hits on any instance never exceed the limit; windows follow the
 * database clock, so app servers with skewed clocks agree.
 */
export async function hitRateLimit(pool: pg.Pool, rule: RateLimitRule): Promise<RateLimitResult> {
  const { rows } = await pool.query<{ hits: number; retry_after: number }>(
    `WITH w AS (
       SELECT to_timestamp(floor(extract(epoch FROM now()) / $2::int) * $2::int) AS start
     )
     INSERT INTO rate_limits (bucket, window_start, hits)
     SELECT $1, w.start, 1 FROM w
     ON CONFLICT (bucket, window_start) DO UPDATE SET hits = rate_limits.hits + 1
     RETURNING hits,
       greatest(1, ceil(extract(epoch FROM window_start) + $2::int - extract(epoch FROM now())))::int
         AS retry_after`,
    [rule.bucket, rule.windowSeconds],
  );
  if (Math.random() < PRUNE_RATE) {
    await pool.query(`DELETE FROM rate_limits WHERE window_start < now() - interval '1 day'`);
  }
  const row = rows[0];
  return {
    allowed: (row?.hits ?? 0) <= rule.limit,
    retryAfterSeconds: row?.retry_after ?? rule.windowSeconds,
  };
}
