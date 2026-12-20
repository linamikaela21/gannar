import { playerRoute } from '@/server/player-route';

/** The demo's scheduled matches and their state, from the server clock (public). */
export function GET(request: Request): Promise<Response> {
  return playerRoute({ kind: 'matches' }, request);
}
