import { playerRoute } from '@/server/player-route';

export function POST(request: Request): Promise<Response> {
  return playerRoute({ kind: 'bet' }, request);
}
