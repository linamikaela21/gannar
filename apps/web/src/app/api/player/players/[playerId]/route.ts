import { getPlayerView, playerJson } from '@/server/player-bff';
import { getPool, log } from '@/server/runtime';

export async function GET(
  _request: Request,
  ctx: { params: Promise<{ playerId: string }> },
): Promise<Response> {
  const { playerId } = await ctx.params;
  return playerJson(() => getPlayerView(getPool(), playerId), log);
}
