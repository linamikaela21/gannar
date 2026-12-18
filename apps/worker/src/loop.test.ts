import { describe, expect, it } from 'vitest';
import { runLoop } from './loop';

function harness(results: (number | Error)[]) {
  const sleeps: number[] = [];
  const logs: Record<string, unknown>[] = [];
  let i = 0;
  return {
    sleeps,
    logs,
    deps: {
      tick: () => {
        const r = results[i++];
        return r instanceof Error ? Promise.reject(r) : Promise.resolve(r ?? 0);
      },
      hadWork: (n: number) => n > 0,
      sleep: (ms: number) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
      shouldStop: () => i >= results.length,
      log: (e: Record<string, unknown>) => logs.push(e),
      idleMs: 500,
      errorBackoffMs: 2000,
    },
  };
}

describe('worker loop', () => {
  it('keeps working without sleeping while there is work, sleeps when idle', async () => {
    const h = harness([5, 3, 0, 2]);
    const res = await runLoop(h.deps);
    expect(res).toEqual({ ticks: 4, errors: 0 });
    expect(h.sleeps).toEqual([500]);
  });

  it('survives a failing tick (e.g. database restarting), backs off and continues', async () => {
    const h = harness([1, new Error('connection terminated'), 4]);
    const res = await runLoop(h.deps);
    expect(res).toEqual({ ticks: 3, errors: 1 });
    expect(h.sleeps).toEqual([2000]);
    expect(h.logs).toContainEqual(
      expect.objectContaining({
        level: 'error',
        msg: 'tick failed',
        error: 'connection terminated',
      }),
    );
  });

  it('stops before starting a new tick once asked to stop', async () => {
    const h = harness([]);
    expect(await runLoop(h.deps)).toEqual({ ticks: 0, errors: 0 });
  });
});
