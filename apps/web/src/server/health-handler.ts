import { checkHealth } from '@gannar/db';
import type pg from 'pg';

const HEADERS = { 'cache-control': 'no-store' };

/**
 * `GET /api/health` is liveness (process up, no I/O, safe to hit every second).
 * `GET /api/health?deep=1` is readiness: database reachable and background jobs keeping up.
 * `degraded` still answers 200 (the instance can serve traffic); only `down` answers 503.
 */
export async function handleHealth(
  request: Request,
  deps: { pool: pg.Pool | undefined },
): Promise<Response> {
  const deep = new URL(request.url).searchParams.has('deep');
  if (!deep || !deps.pool) {
    return Response.json({ status: 'ok', check: 'liveness' }, { headers: HEADERS });
  }
  const report = await checkHealth(deps.pool);
  return Response.json(
    { ...report, check: 'readiness' },
    { status: report.status === 'down' ? 503 : 200, headers: HEADERS },
  );
}
