import pg from 'pg';
export interface PoolOptions {
  max?: number;
  /** Called when an IDLE connection dies (DB restart, failover, network cut). */
  onError?: (err: Error) => void;
}

import { createLogger } from '@gannar/core';

const logger = createLogger('db');

function logPoolError(err: Error): void {
  logger.error('idle database connection lost; it will be replaced on next use', { error: err });
}

export function createPool(url = process.env.DATABASE_URL, opts: PoolOptions = {}): pg.Pool {
  if (!url) throw new Error('DATABASE_URL is not set');
  const pool = new pg.Pool({
    connectionString: url,
    max: opts.max ?? Number(process.env.DB_POOL_MAX ?? 20),
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  });
  // pg.Pool emits 'error' when an idle client is terminated by the server. Without a listener
  // Node treats it as an uncaught exception and kills the process (worker or web instance).
  // The broken client is already removed from the pool; the next query opens a new one.
  pool.on('error', opts.onError ?? logPoolError);
  return pool;
}
