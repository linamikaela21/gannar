import type pg from 'pg';

export interface HealthReport {
  status: 'ok' | 'degraded' | 'down';
  database: { ok: boolean; latencyMs: number; error?: string };
  migrations: { applied: string[] };
  settlements: { pending: number; waitingDebit: number; failed: number; oldestPendingSec: number };
  reservations: { overdue: number };
  issues: string[];
}

export interface HealthOptions {
  /** Pending settlements older than this mean the worker is not keeping up (or not running). */
  maxBacklogAgeSec?: number;
  /** RESERVED bets this long past expiry mean the expiry job is not running. */
  maxOverdueSec?: number;
}

/**
 * Readiness of one instance: can it reach the database, and are the background jobs keeping up?
 * Never throws: an unreachable database is reported as `down`. All counters use partial indexes
 * or tiny tables, so the check is cheap enough to poll.
 */
export async function checkHealth(pool: pg.Pool, opts: HealthOptions = {}): Promise<HealthReport> {
  const maxBacklogAgeSec = opts.maxBacklogAgeSec ?? 300;
  const maxOverdueSec = opts.maxOverdueSec ?? 300;
  const t0 = performance.now();
  try {
    await pool.query('SELECT 1');
    const latencyMs = Math.round((performance.now() - t0) * 1000) / 1000;
    const [migrations, inbox, overdue] = await Promise.all([
      pool.query<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name'),
      pool.query<{ pending: number; waiting: number; failed: number; oldest: number }>(
        `SELECT count(*) FILTER (WHERE status = 'PENDING')::int       AS pending,
                count(*) FILTER (WHERE status = 'WAITING_DEBIT')::int AS waiting,
                count(*) FILTER (WHERE status = 'FAILED')::int        AS failed,
                COALESCE(EXTRACT(EPOCH FROM now() - min(received_at)
                  FILTER (WHERE status = 'PENDING')), 0)::float8      AS oldest
           FROM settlement_inbox WHERE status IN ('PENDING','WAITING_DEBIT','FAILED')`,
      ),
      pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM bets
          WHERE status = 'RESERVED' AND expires_at < now() - make_interval(secs => $1)`,
        [maxOverdueSec],
      ),
    ]);
    const row = inbox.rows[0] ?? { pending: 0, waiting: 0, failed: 0, oldest: 0 };
    const settlements = {
      pending: row.pending,
      waitingDebit: row.waiting,
      failed: row.failed,
      oldestPendingSec: Math.floor(row.oldest),
    };
    const reservations = { overdue: overdue.rows[0]?.n ?? 0 };
    const issues: string[] = [];
    if (settlements.failed > 0) issues.push(`${String(settlements.failed)} settlements failed`);
    if (settlements.oldestPendingSec > maxBacklogAgeSec)
      issues.push(`settlement backlog older than ${String(maxBacklogAgeSec)}s`);
    if (reservations.overdue > 0)
      issues.push(`${String(reservations.overdue)} reservations past expiry`);
    return {
      status: issues.length ? 'degraded' : 'ok',
      database: { ok: true, latencyMs },
      migrations: { applied: migrations.rows.map((r) => r.name) },
      settlements,
      reservations,
      issues,
    };
  } catch (err) {
    return {
      status: 'down',
      database: {
        ok: false,
        latencyMs: Math.round(performance.now() - t0),
        error: err instanceof Error ? err.message : String(err),
      },
      migrations: { applied: [] },
      settlements: { pending: 0, waitingDebit: 0, failed: 0, oldestPendingSec: 0 },
      reservations: { overdue: 0 },
      issues: ['database unreachable'],
    };
  }
}
