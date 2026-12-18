import { createHash } from 'node:crypto';
import { canonicalJson } from '@gannar/core';
import type pg from 'pg';
import { withTransaction } from './tx';

export type ResponseBody = Record<string, unknown> & { status?: string; reasonCode?: string };

export interface OperationResult {
  httpStatus: number;
  body: ResponseBody;
  /** true when the response was served from the idempotency store (no new effects). */
  replayed: boolean;
}

export type Outcome = Omit<OperationResult, 'replayed'> & {
  /**
   * The answer depends on state that may still change (e.g. debit before its reserve exists):
   * it is returned but NOT stored, so a later retry is evaluated again.
   */
  transient?: boolean;
};

export function payloadHash(payload: unknown): string {
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

interface IdempotentOp {
  key: string;
  operation: 'reserve' | 'debit' | 'settle' | 'cancel';
  reserveId: string;
  payload: unknown;
}

/**
 * Runs `fn` exactly once per idempotency key, inside ONE transaction with its effects.
 *
 * The key row is inserted first. A concurrent request with the same key blocks on the unique
 * index until the first transaction commits, then sees the stored response (or, if the first
 * rolled back, proceeds itself). Because the key and the money movements commit atomically,
 * there is no "half-done" state to recover after a crash.
 */
export async function runIdempotent(
  pool: pg.Pool,
  op: IdempotentOp,
  fn: (client: pg.PoolClient) => Promise<Outcome>,
): Promise<OperationResult> {
  const hash = payloadHash(op.payload);
  return withTransaction(pool, async (client) => {
    const inserted = await client.query(
      `INSERT INTO idempotency_keys (key, operation, reserve_id, payload_hash, status, http_status, response)
       VALUES ($1, $2, $3, $4, 'IN_PROGRESS', 0, '{}')
       ON CONFLICT (key) DO NOTHING`,
      [op.key, op.operation, op.reserveId, hash],
    );
    if (inserted.rowCount === 0) {
      const { rows } = await client.query<{
        payload_hash: string;
        http_status: number;
        response: ResponseBody;
      }>('SELECT payload_hash, http_status, response FROM idempotency_keys WHERE key = $1', [
        op.key,
      ]);
      const stored = rows[0];
      if (!stored) throw new Error(`idempotency key ${op.key} vanished`);
      if (stored.payload_hash !== hash) {
        return {
          httpStatus: 409,
          body: {
            error: 'IDEMPOTENCY_CONFLICT',
            message: `${op.key} was already used with a different payload`,
          },
          replayed: false,
        };
      }
      return { httpStatus: stored.http_status, body: stored.response, replayed: true };
    }

    const outcome = await fn(client);
    if (outcome.transient) {
      await client.query('DELETE FROM idempotency_keys WHERE key = $1', [op.key]);
      return { httpStatus: outcome.httpStatus, body: outcome.body, replayed: false };
    }
    await client.query(
      `UPDATE idempotency_keys
         SET status = 'COMPLETED', http_status = $2, response = $3, updated_at = now()
       WHERE key = $1`,
      [op.key, outcome.httpStatus, JSON.stringify(outcome.body)],
    );
    return { httpStatus: outcome.httpStatus, body: outcome.body, replayed: false };
  });
}

export function validationError(issues: unknown): OperationResult {
  return {
    httpStatus: 400,
    body: { error: 'VALIDATION_ERROR', issues },
    replayed: false,
  };
}
