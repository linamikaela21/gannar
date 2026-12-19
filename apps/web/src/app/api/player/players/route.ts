import { playerRoute } from '@/server/player-route';

/** The players this browser created (session cookie). */
export function GET(request: Request): Promise<Response> {
  return playerRoute({ kind: 'list' }, request);
}

/** Creates a demo player and adds it to this browser's session (rate limited per IP). */
export function POST(request: Request): Promise<Response> {
  return playerRoute({ kind: 'create' }, request);
}
