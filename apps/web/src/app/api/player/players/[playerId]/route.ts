import { playerRoute } from '@/server/player-route';

export async function GET(
  request: Request,
  ctx: { params: Promise<{ playerId: string }> },
): Promise<Response> {
  const { playerId } = await ctx.params;
  return playerRoute({ kind: 'view', playerId }, request);
}
