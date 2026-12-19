import { playerRoute } from '@/server/player-route';

export async function POST(
  request: Request,
  ctx: { params: Promise<{ reserveId: string }> },
): Promise<Response> {
  const { reserveId } = await ctx.params;
  return playerRoute({ kind: 'finish', reserveId }, request);
}
