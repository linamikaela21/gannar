import { createLogger } from '@gannar/core';
import type pg from 'pg';

const logger = createLogger('db');

/** Runs `fn` inside BEGIN/COMMIT; any error rolls back and is re-thrown. */
export async function withTransaction<T>(
  pool: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch((rollbackErr: unknown) => {
      // The connection is broken; surface the original error, but do not lose this one.
      logger.error('rollback failed', { error: rollbackErr });
    });
    throw err;
  } finally {
    client.release();
  }
}
