import { finishBet, playerJson, readJson } from '@/server/player-bff';
import { getPool, log } from '@/server/runtime';

export async function POST(
  request: Request,
  ctx: { params: Promise<{ reserveId: string }> },
): Promise<Response> {
  const { reserveId } = await ctx.params;
  return playerJson(async () => {
    const body = await readJson<{ playerId?: unknown }>(request);
    const playerId = typeof body.playerId === 'string' ? body.playerId : '';
    return finishBet(getPool(), { playerId, reserveId });
  }, log);
}
