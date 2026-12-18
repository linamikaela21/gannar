import { placeBet, playerJson, readJson } from '@/server/player-bff';
import { getPool, log } from '@/server/runtime';

export function POST(request: Request): Promise<Response> {
  return playerJson(async () => {
    const body = await readJson<Record<string, unknown>>(request);
    // Shape checks only; placeBet and the reserve use case validate the values.
    return placeBet(getPool(), {
      playerId: typeof body.playerId === 'string' ? body.playerId : '',
      stake: typeof body.stake === 'string' ? body.stake : '',
      selections: Array.isArray(body.selections) ? (body.selections as never[]) : [],
    });
  }, log);
}
