import { listConfigHistory } from '@gannar/db';
import { adminJson, limitParam } from '@/server/admin-route';
import { getPool } from '@/server/runtime';

/** Rule versions, newest first, each with its diff. `cursor` = version to continue before. */
export function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const cursor = params.get('cursor');
  const before = cursor === null ? undefined : Number(cursor);
  if (before !== undefined && !(Number.isSafeInteger(before) && before > 0)) {
    return Promise.resolve(Response.json({ error: 'INVALID_CURSOR' }, { status: 400 }));
  }
  return adminJson('OPERATOR', async () => {
    const { items, nextBefore } = await listConfigHistory(getPool(), {
      limit: limitParam(params) ?? 10,
      ...(before ? { before } : {}),
    });
    return { items, nextCursor: nextBefore === null ? null : String(nextBefore) };
  });
}
