import type { RiskLevel, Signal, SignalName } from '@gannar/core';
import type pg from 'pg';

/**
 * Read models for the back office. Cursor (keyset) pagination: stable while new rows arrive,
 * and O(page) instead of OFFSET scans.
 */

export interface Page<T> {
  items: T[];
  /** Opaque; null on the last page. */
  nextCursor: string | null;
}

export interface BackofficePlayer {
  id: string;
  displayName: string;
  /** The player's level in force: the manual override if any, else the automatic one. */
  level: RiskLevel | null;
  /** Automatic level: rises with risky requests, drops one step after a quiet period. */
  autoLevel: RiskLevel | null;
  /** Manual level set by an ADMIN (audited), or null. */
  levelOverride: RiskLevel | null;
  /** Level and score of the last request alone. */
  lastLevel: RiskLevel | null;
  score: number | null;
  signals: Partial<Record<SignalName, Signal>>;
  requestsAnalyzed: number;
  accepted: number;
  rejected: number;
  openLiability: string;
  available: string;
  reserved: string;
  updatedAt: string;
}

const MAX_LIMIT = 100;
const clampLimit = (limit = 25) => Math.max(1, Math.min(MAX_LIMIT, Math.floor(limit)));

function encodeCursor(parts: (string | number)[]): string {
  return Buffer.from(JSON.stringify(parts)).toString('base64url');
}

function decodeCursor(cursor: string, check: (parts: unknown[]) => boolean): unknown[] {
  let parts: unknown;
  try {
    parts = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new Error('Invalid cursor');
  }
  if (Array.isArray(parts) && check(parts)) return parts;
  throw new Error('Invalid cursor');
}

interface PlayerRow {
  id: string;
  display_name: string | null;
  last_level: RiskLevel | null;
  last_score: number | null;
  last_signals: Partial<Record<SignalName, Signal>> | null;
  risk_level: RiskLevel | null;
  risk_level_override: RiskLevel | null;
  requests_analyzed: string;
  accepted_count: string;
  rejected_count: string;
  open_liability: string;
  available: string;
  reserved: string;
  updated_at: Date;
  created_ts: string;
}

const PLAYER_SELECT = `
  SELECT id, display_name, last_level, last_score, last_signals, risk_level, risk_level_override,
         requests_analyzed,
         accepted_count, rejected_count, open_liability, available, reserved, updated_at,
         created_at::text AS created_ts
    FROM players`;

function toPlayer(r: PlayerRow): BackofficePlayer {
  return {
    id: r.id,
    displayName: r.display_name ?? r.id,
    level: r.risk_level_override ?? r.risk_level,
    autoLevel: r.risk_level,
    levelOverride: r.risk_level_override,
    lastLevel: r.last_level,
    score: r.last_score,
    signals: r.last_signals ?? {},
    requestsAnalyzed: Number(r.requests_analyzed),
    accepted: Number(r.accepted_count),
    rejected: Number(r.rejected_count),
    openLiability: r.open_liability,
    available: r.available,
    reserved: r.reserved,
    updatedAt: r.updated_at.toISOString(),
  };
}

export async function listBackofficePlayers(
  pool: pg.Pool,
  opts: { limit?: number; cursor?: string } = {},
): Promise<Page<BackofficePlayer>> {
  const limit = clampLimit(opts.limit);
  const params: unknown[] = [limit + 1];
  let where = '';
  if (opts.cursor) {
    // created_at travels as text: a JS Date would drop Postgres' microseconds.
    const [ts, id] = decodeCursor(
      opts.cursor,
      (p) => p.length === 2 && typeof p[0] === 'string' && typeof p[1] === 'string',
    ) as [string, string];
    params.push(ts, id);
    where = 'WHERE (created_at, id) < ($2::timestamptz, $3)';
  }
  const { rows } = await pool.query<PlayerRow>(
    `${PLAYER_SELECT} ${where} ORDER BY created_at DESC, id DESC LIMIT $1`,
    params,
  );
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(toPlayer),
    nextCursor: more && last ? encodeCursor([last.created_ts, last.id]) : null,
  };
}

export async function getBackofficePlayer(
  pool: pg.Pool,
  id: string,
): Promise<BackofficePlayer | undefined> {
  const { rows } = await pool.query<PlayerRow>(`${PLAYER_SELECT} WHERE id = $1`, [id]);
  const r = rows[0];
  return r && toPlayer(r);
}

export interface DecisionSummary {
  id: number;
  reserveId: string;
  playerId: string;
  outcome: 'ACCEPTED' | 'REJECTED';
  reasonCode: string | null;
  reason: string | null;
  score: number | null;
  level: RiskLevel | null;
  configVersion: number;
  latencyMs: number;
  createdAt: string;
}

export interface DecisionFilters {
  limit?: number;
  cursor?: string;
  playerId?: string;
  outcome?: 'ACCEPTED' | 'REJECTED';
}

export async function listDecisions(
  pool: pg.Pool,
  opts: DecisionFilters = {},
): Promise<Page<DecisionSummary>> {
  const limit = clampLimit(opts.limit);
  const params: unknown[] = [limit + 1];
  const filters: string[] = [];
  const add = (sql: string, value: unknown) => {
    params.push(value);
    filters.push(sql.replace('?', `$${String(params.length)}`));
  };
  if (opts.cursor) {
    const [id] = decodeCursor(opts.cursor, (p) => p.length === 1 && Number.isSafeInteger(p[0])) as [
      number,
    ];
    add('id < ?', id);
  }
  if (opts.playerId) add('player_id = ?', opts.playerId);
  if (opts.outcome) add('outcome = ?', opts.outcome);

  const { rows } = await pool.query<{
    id: string;
    reserve_id: string;
    player_id: string;
    outcome: 'ACCEPTED' | 'REJECTED';
    reason_code: string | null;
    reason: string | null;
    score: number | null;
    level: RiskLevel | null;
    config_version: number;
    latency_ms: string | null;
    created_at: Date;
  }>(
    `SELECT id, reserve_id, player_id, outcome, reason_code, reason, score, level,
            config_version, latency_ms, created_at
       FROM risk_decisions
      ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
      ORDER BY id DESC
      LIMIT $1`,
    params,
  );
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map((r) => ({
      id: Number(r.id),
      reserveId: r.reserve_id,
      playerId: r.player_id,
      outcome: r.outcome,
      reasonCode: r.reason_code,
      reason: r.reason,
      score: r.score,
      level: r.level,
      configVersion: r.config_version,
      latencyMs: Number(r.latency_ms ?? 0),
      createdAt: r.created_at.toISOString(),
    })),
    nextCursor: more && last ? encodeCursor([Number(last.id)]) : null,
  };
}

export interface BackofficeMetrics {
  windowMinutes: number;
  decisions: number;
  accepted: number;
  rejected: number;
  rejectRatePct: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  byLevel: Partial<Record<RiskLevel, number>>;
  topReasons: { reasonCode: string; count: number }[];
  openBets: number;
  globalExposure: string;
}

const WINDOW_MINUTES = 5;

/** Recent activity (last 5 minutes, served by the created_at index) plus current exposure. */
export async function backofficeMetrics(pool: pg.Pool): Promise<BackofficeMetrics> {
  const recent = `created_at > now() - make_interval(mins => ${String(WINDOW_MINUTES)})`;
  const [totals, levels, reasons, house] = await Promise.all([
    pool.query<{ total: string; accepted: string; p50: number | null; p95: number | null }>(
      `SELECT count(*) AS total,
              count(*) FILTER (WHERE outcome = 'ACCEPTED') AS accepted,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms)::float8 AS p50,
              percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms)::float8 AS p95
         FROM risk_decisions WHERE ${recent}`,
    ),
    pool.query<{ level: RiskLevel; n: string }>(
      `SELECT level, count(*) AS n FROM risk_decisions
        WHERE ${recent} AND level IS NOT NULL GROUP BY level`,
    ),
    pool.query<{ reason_code: string; n: string }>(
      `SELECT reason_code, count(*) AS n FROM risk_decisions
        WHERE ${recent} AND outcome = 'REJECTED' AND reason_code IS NOT NULL
        GROUP BY reason_code ORDER BY n DESC, reason_code LIMIT 5`,
    ),
    pool.query<{ open_bets: string; exposure: string }>(
      `SELECT (SELECT count(*) FROM bets WHERE status IN ('RESERVED','DEBITED')) AS open_bets,
              (SELECT COALESCE(sum(used), 0) FROM exposure_shards WHERE scope = 'global')::numeric(18,2)
                AS exposure`,
    ),
  ]);
  const t = totals.rows[0];
  const total = Number(t?.total ?? 0);
  const accepted = Number(t?.accepted ?? 0);
  const round = (n: number | null | undefined) => Math.round((n ?? 0) * 1000) / 1000;
  return {
    windowMinutes: WINDOW_MINUTES,
    decisions: total,
    accepted,
    rejected: total - accepted,
    rejectRatePct: total === 0 ? 0 : Math.round(((total - accepted) * 1000) / total) / 10,
    latencyP50Ms: round(t?.p50),
    latencyP95Ms: round(t?.p95),
    byLevel: Object.fromEntries(levels.rows.map((r) => [r.level, Number(r.n)])),
    topReasons: reasons.rows.map((r) => ({ reasonCode: r.reason_code, count: Number(r.n) })),
    openBets: Number(house.rows[0]?.open_bets ?? 0),
    globalExposure: house.rows[0]?.exposure ?? '0.00',
  };
}
