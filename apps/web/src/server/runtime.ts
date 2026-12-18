import { createPool } from '@gannar/db';
import type pg from 'pg';

/** One pool per server process (kept on globalThis so dev hot-reload does not leak pools). */
const g = globalThis as typeof globalThis & { __gannarPool?: pg.Pool };

export function getPool(): pg.Pool {
  g.__gannarPool ??= createPool();
  return g.__gannarPool;
}

export function log(event: Record<string, unknown>): void {
  console.log(JSON.stringify({ time: new Date().toISOString(), service: 'web', ...event }));
}
