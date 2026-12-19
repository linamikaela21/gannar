import { createLogger, eventLog } from '@gannar/core';
import { createPool } from '@gannar/db';
import type pg from 'pg';

export const logger = createLogger('web');
export const log = eventLog(logger);

/** One pool per server process (kept on globalThis so dev hot-reload does not leak pools). */
const g = globalThis as typeof globalThis & { __gannarPool?: pg.Pool };

export function getPool(): pg.Pool {
  g.__gannarPool ??= createPool(process.env.DATABASE_URL, {
    onError: (err) => {
      logger.error('idle database connection lost; it will be replaced on next use', {
        error: err,
      });
    },
  });
  return g.__gannarPool;
}
