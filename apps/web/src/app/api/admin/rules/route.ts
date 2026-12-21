import { loadCurrentConfig, publishRiskConfig } from '@gannar/db';
import { adminJson } from '@/server/admin-route';
import { getPool } from '@/server/runtime';

/** Rules in force (version + config). */
export function GET(): Promise<Response> {
  return adminJson('OPERATOR', () => loadCurrentConfig(getPool()));
}

/** Publishes a new version (ADMIN only): `{ config, reason }`; the author is the signed-in user. */
export function POST(request: Request): Promise<Response> {
  return adminJson('ADMIN', async (user) => {
    const body = (await request.json().catch(() => null)) as {
      config?: unknown;
      reason?: unknown;
    } | null;
    const result = await publishRiskConfig(getPool(), {
      config: body?.config,
      reason: typeof body?.reason === 'string' ? body.reason : '',
      changedBy: user.name,
      changedById: user.id,
    });
    return result.ok
      ? Response.json(result, { status: 201 })
      : Response.json({ error: 'INVALID_RULES', errors: result.errors }, { status: 400 });
  });
}
