import { getDecision } from '@gannar/db';
import { adminJson } from '@/server/admin-route';
import { getPool } from '@/server/runtime';

export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const id = Number((await ctx.params).id);
  return adminJson('OPERATOR', async () =>
    Number.isSafeInteger(id) && id > 0 ? getDecision(getPool(), id) : undefined,
  );
}
