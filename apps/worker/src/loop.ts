export interface LoopDeps<T> {
  tick: () => Promise<T>;
  /** true when the tick found work (then the loop continues without sleeping). */
  hadWork: (result: T) => boolean;
  sleep: (ms: number) => Promise<void>;
  shouldStop: () => boolean;
  log: (event: Record<string, unknown>) => void;
  idleMs: number;
  errorBackoffMs: number;
}

/**
 * Worker main loop. A failing tick (database restarting, network blip) is logged and retried
 * after a back-off: the process never dies because of it, and nothing is lost because every
 * result is already persisted in the inbox. Stops between ticks (graceful SIGTERM).
 */
export async function runLoop<T>(deps: LoopDeps<T>): Promise<{ ticks: number; errors: number }> {
  let ticks = 0;
  let errors = 0;
  while (!deps.shouldStop()) {
    ticks++;
    try {
      const result = await deps.tick();
      if (!deps.hadWork(result) && !deps.shouldStop()) await deps.sleep(deps.idleMs);
    } catch (err) {
      errors++;
      deps.log({
        level: 'error',
        msg: 'tick failed',
        error: err instanceof Error ? err.message : String(err),
      });
      if (!deps.shouldStop()) await deps.sleep(deps.errorBackoffMs);
    }
  }
  return { ticks, errors };
}
