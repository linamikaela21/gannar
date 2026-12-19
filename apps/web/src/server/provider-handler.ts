import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  cancel,
  debit,
  gateProviderOperation,
  processSettlement,
  reserve,
  settle,
  type OperationResult,
} from '@gannar/db';
import type pg from 'pg';

export type ProviderOperation = 'reserve' | 'debit' | 'settle' | 'cancel';

export interface ProviderDeps {
  pool: pg.Pool;
  /** Hex SHA-256 of the provider API key (the key itself is never stored). */
  apiKeySha256: string | undefined;
  /** Runs work after the response is sent (next/server `after` in production). */
  defer: (task: () => Promise<unknown>) => void;
  log: (event: Record<string, unknown>) => void;
}

const OPERATIONS: Record<
  ProviderOperation,
  (pool: pg.Pool, raw: unknown) => Promise<OperationResult>
> = { reserve, debit, settle, cancel };

/** Constant-time comparison of SHA-256 digests; fails closed when no key is configured. */
export function isAuthorized(request: Request, apiKeySha256: string | undefined): boolean {
  if (!apiKeySha256 || !/^[0-9a-f]{64}$/i.test(apiKeySha256)) return false;
  const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  const provided = request.headers.get('x-api-key') ?? bearer;
  if (!provided) return false;
  const a = createHash('sha256').update(provided).digest();
  const b = Buffer.from(apiKeySha256, 'hex');
  return timingSafeEqual(a, b);
}

function json(body: unknown, status: number, headers: Record<string, string>): Response {
  return Response.json(body, { status, headers });
}

/**
 * Thin HTTP adapter over the transactional use cases. Every response carries a request id and a
 * Server-Timing header; every request produces one JSON log line with the decision outcome, the
 * reason and the latency, so a specific rejection (and its cost) can be explained from logs.
 */
export async function handleProvider(
  op: ProviderOperation,
  request: Request,
  deps: ProviderDeps,
): Promise<Response> {
  const started = performance.now();
  const requestId = request.headers.get('x-request-id') ?? randomUUID();
  const base = { 'x-request-id': requestId };
  const finish = (
    status: number,
    body: Record<string, unknown>,
    extra: Record<string, unknown> = {},
    headers: Record<string, string> = {},
  ): Response => {
    const latencyMs = Math.round((performance.now() - started) * 1000) / 1000;
    deps.log({
      level: status >= 500 ? 'error' : 'info',
      msg: 'provider request',
      requestId,
      op,
      httpStatus: status,
      latencyMs,
      ...extra,
    });
    return json(body, status, {
      ...base,
      ...headers,
      'server-timing': `total;dur=${String(latencyMs)}`,
    });
  };

  if (!isAuthorized(request, deps.apiKeySha256)) {
    return finish(401, { error: 'UNAUTHORIZED' }, { reason: 'invalid or missing API key' });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return finish(400, { error: 'INVALID_JSON' });
  }

  try {
    // One transaction per player at a time in this process (queued in memory, not on pooled
    // connections), with a bounded queue: beyond it the provider gets 429 and retries.
    const playerId = (payload as { playerId?: unknown }).playerId;
    const run = () => OPERATIONS[op](deps.pool, payload);
    const result =
      typeof playerId === 'string' ? await gateProviderOperation(playerId, run) : await run();
    const body = result.body;
    const reserveId =
      typeof (payload as { reserveId?: unknown }).reserveId === 'string'
        ? (payload as { reserveId: string }).reserveId
        : undefined;

    // Apply results as soon as possible; the worker is the durable fallback.
    if (reserveId && result.httpStatus < 300 && (op === 'settle' || op === 'debit')) {
      deps.defer(() => processSettlement(deps.pool, reserveId));
    }

    return finish(
      result.httpStatus,
      body,
      {
        reserveId,
        playerId: (payload as { playerId?: unknown }).playerId,
        outcome: body.status,
        reasonCode: body.reasonCode ?? body.error,
        decisionId: body.decisionId,
        replayed: result.replayed,
      },
      { 'idempotent-replayed': String(result.replayed) },
    );
  } catch (err) {
    // Unexpected (e.g. database unavailable). The transaction rolled back: no money moved, and
    // the provider will retry. Details go to the log, not to the client.
    return finish(
      503,
      { error: 'TEMPORARILY_UNAVAILABLE', requestId },
      { error: err instanceof Error ? err.message : String(err) },
      { 'retry-after': '1' },
    );
  }
}
