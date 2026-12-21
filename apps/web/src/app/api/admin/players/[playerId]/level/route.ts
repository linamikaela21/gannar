import { isRiskLevel } from '@gannar/core';
import { listPlayerLevelChanges, setPlayerLevelOverride } from '@gannar/db';
import { adminJson } from '@/server/admin-route';
import { getPool } from '@/server/runtime';

type Ctx = { params: Promise<{ playerId: string }> };

/** Manual level changes of a player, newest first (audit trail). */
export async function GET(_request: Request, ctx: Ctx): Promise<Response> {
  const { playerId } = await ctx.params;
  return adminJson('OPERATOR', async () => ({
    items: await listPlayerLevelChanges(getPool(), playerId),
  }));
}

/**
 * ADMIN only: `{ level, reason }` fixes the player's level (`level: null` returns it to the
 * automatic one). The author is the signed-in user; every change is audited.
 */
export async function POST(request: Request, ctx: Ctx): Promise<Response> {
  const { playerId } = await ctx.params;
  return adminJson('ADMIN', async (user) => {
    const body = (await request.json().catch(() => null)) as {
      level?: unknown;
      reason?: unknown;
    } | null;
    const level = body?.level ?? null;
    if (level !== null && !isRiskLevel(level)) {
      return Response.json({ error: 'INVALID_LEVEL' }, { status: 400 });
    }
    const result = await setPlayerLevelOverride(getPool(), {
      playerId,
      level,
      reason: typeof body?.reason === 'string' ? body.reason : '',
      changedBy: user.name,
      changedById: user.id,
    });
    if (result.ok) return Response.json(result, { status: 201 });
    const status = result.errors.includes('unknown player') ? 404 : 400;
    return Response.json({ error: 'INVALID_LEVEL_CHANGE', errors: result.errors }, { status });
  });
}
