import { after } from 'next/server';
import { demoSchedule, handlePlayer, playerLimits, type PlayerAction } from './player-handler';
import { playerSessionSecret } from './player-session';
import { getPool, log } from './runtime';

/** Runs a player API action with the production dependencies (app/api/player/*). */
export function playerRoute(action: PlayerAction, request: Request): Promise<Response> {
  return handlePlayer(action, request, {
    pool: getPool(),
    sessionSecret: playerSessionSecret(process.env),
    apiKeySha256: process.env.PROVIDER_API_KEY_SHA256,
    limits: playerLimits(process.env),
    schedule: demoSchedule(process.env),
    now: () => new Date(),
    // Best effort: the worker (or the cron in production) settles anything left behind.
    defer: (task) => {
      after(async () => {
        try {
          await task();
        } catch (err) {
          log({ level: 'warn', msg: 'deferred demo settlement failed', error: String(err) });
        }
      });
    },
    log,
  });
}
