import type { OperationResult } from './idempotency';

/**
 * In-process queue per player: at most one money transaction per wallet at a time in this
 * process. The database lock (`players ... FOR UPDATE`) remains the guarantee across processes;
 * this gate only keeps queued requests of a busy wallet waiting in memory instead of each one
 * holding a pooled connection while blocked on the row lock. Without it a single hot player
 * can occupy the whole pool and stall every other player.
 *
 * Backpressure: with `maxQueued`, a player that already has that many requests in flight here
 * is answered at once (PlayerBusyError -> 429) instead of queueing without bound. Nothing was
 * started, so the provider can simply retry.
 */
export class PlayerBusyError extends Error {
  constructor(readonly playerId: string) {
    super(`player ${playerId} has too many requests in flight`);
    this.name = 'PlayerBusyError';
  }
}

interface Lane {
  tail: Promise<unknown>;
  inFlight: number;
}

const lanes = new Map<string, Lane>();

export function withPlayerGate<T>(
  playerId: string,
  work: () => Promise<T>,
  opts: { maxQueued?: number } = {},
): Promise<T> {
  const lane = lanes.get(playerId) ?? { tail: Promise.resolve(), inFlight: 0 };
  if (opts.maxQueued !== undefined && lane.inFlight >= opts.maxQueued) {
    return Promise.reject(new PlayerBusyError(playerId));
  }
  lane.inFlight++;
  lanes.set(playerId, lane);
  const run = lane.tail.then(work, work);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  lane.tail = tail;
  void tail.then(() => {
    lane.inFlight--;
    if (lane.inFlight === 0 && lanes.get(playerId) === lane) lanes.delete(playerId);
  });
  return run;
}

/** Requests one player may have queued in one process before getting 429 (PLAYER_MAX_QUEUED). */
const MAX_QUEUED = Number(process.env.PLAYER_MAX_QUEUED ?? 16);

/** Provider operations (reserve/debit/cancel): the gate with backpressure mapped to a 429. */
export async function gateProviderOperation(
  playerId: string,
  work: () => Promise<OperationResult>,
): Promise<OperationResult> {
  try {
    return await withPlayerGate(playerId, work, { maxQueued: MAX_QUEUED });
  } catch (err) {
    if (!(err instanceof PlayerBusyError)) throw err;
    return {
      httpStatus: 429,
      body: {
        error: 'PLAYER_BUSY',
        message: `Too many requests in flight for player ${playerId}; retry shortly`,
      },
      replayed: false,
    };
  }
}
