import { hostname } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPool, runWorkerTick, type TickResult } from '@gannar/db';
import { runLoop } from './loop';

/** Durable settlement processor + reservation expiry. Run several instances safely. */
const pool = createPool();
const owner = `${hostname()}-${String(process.pid)}`;
const log = (event: Record<string, unknown>) => {
  console.log(
    JSON.stringify({ time: new Date().toISOString(), service: 'worker', owner, ...event }),
  );
};

let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    log({ level: 'info', msg: `${signal} received, finishing current tick` });
    stopping = true;
  });
}

log({ level: 'info', msg: 'worker started' });
const result = await runLoop<TickResult>({
  tick: async () => {
    const r = await runWorkerTick(pool, {
      owner,
      batch: Number(process.env.WORKER_BATCH ?? 500),
      leaseSec: 30,
      concurrency: Number(process.env.WORKER_CONCURRENCY ?? 20),
    });
    if (r.claimed > 0 || r.expired > 0) log({ level: 'info', msg: 'tick', ...r });
    return r;
  },
  hadWork: (r) => r.claimed > 0 || r.expired > 0,
  sleep: (ms) => sleep(ms),
  shouldStop: () => stopping,
  log,
  idleMs: 500,
  errorBackoffMs: 2000,
});
log({ level: 'info', msg: 'worker stopped', ...result });
await pool.end();
