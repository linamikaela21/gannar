import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { runWorkerTick } from '@gannar/db';
import type pg from 'pg';

export interface WorkerTickDeps {
  pool: pg.Pool;
  /** WORKER_TICK_SECRET. Without it the endpoint refuses every call (fails closed). */
  secret: string | undefined;
  log: (event: Record<string, unknown>) => void;
  /** Stop starting new ticks after this long (serverless functions have a time limit). */
  budgetMs?: number;
}

const digest = (s: string) => createHash('sha256').update(s).digest();

function authorized(request: Request, secret: string | undefined): boolean {
  if (!secret || secret.length < 16) return false;
  const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  const provided = request.headers.get('x-worker-secret') ?? bearer;
  return provided !== undefined && timingSafeEqual(digest(provided), digest(secret));
}

/**
 * Serverless stand-in for the permanent worker (ADR-3): an external cron calls it every minute.
 * Runs the same `runWorkerTick` as apps/worker until the queue is empty or the time budget is
 * spent. Overlapping calls are safe: claims use leases + SKIP LOCKED, so nothing is paid twice.
 */
export async function handleWorkerTick(request: Request, deps: WorkerTickDeps): Promise<Response> {
  if (!authorized(request, deps.secret)) {
    return Response.json({ error: 'UNAUTHORIZED' }, { status: 401 });
  }
  const started = performance.now();
  const budgetMs = deps.budgetMs ?? 8_000;
  const owner = `tick-${randomUUID()}`;
  const totals = {
    ticks: 0,
    claimed: 0,
    done: 0,
    waiting: 0,
    failed: 0,
    discarded: 0,
    errors: 0,
    expired: 0,
  };
  try {
    while (performance.now() - started < budgetMs) {
      const r = await runWorkerTick(deps.pool, { owner, batch: 200, leaseSec: 30, concurrency: 8 });
      totals.ticks++;
      for (const k of [
        'claimed',
        'done',
        'waiting',
        'failed',
        'discarded',
        'errors',
        'expired',
      ] as const)
        totals[k] += r[k];
      // Only items that finished count as progress; WAITING_DEBIT ones would loop forever.
      if (r.done + r.failed + r.discarded + r.expired === 0) break;
    }
  } catch (err) {
    deps.log({ level: 'error', msg: 'worker tick failed', owner, error: String(err), ...totals });
    return Response.json({ error: 'TEMPORARILY_UNAVAILABLE', ...totals }, { status: 503 });
  }
  const durationMs = Math.round(performance.now() - started);
  deps.log({ level: 'info', msg: 'worker tick', owner, durationMs, ...totals });
  return Response.json({ ...totals, durationMs }, { headers: { 'cache-control': 'no-store' } });
}
