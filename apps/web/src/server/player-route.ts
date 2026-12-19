import { handlePlayer, playerLimits, type PlayerAction } from './player-handler';
import { playerSessionSecret } from './player-session';
import { getPool, log } from './runtime';

/** Runs a player API action with the production dependencies (app/api/player/*). */
export function playerRoute(action: PlayerAction, request: Request): Promise<Response> {
  return handlePlayer(action, request, {
    pool: getPool(),
    sessionSecret: playerSessionSecret(process.env),
    apiKeySha256: process.env.PROVIDER_API_KEY_SHA256,
    limits: playerLimits(process.env),
    log,
  });
}
