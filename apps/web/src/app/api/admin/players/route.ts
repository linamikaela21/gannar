import { listBackofficePlayers } from '@gannar/db';
import { adminJson, limitParam } from '@/server/admin-route';
import { getPool } from '@/server/runtime';

export function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const cursor = params.get('cursor');
  const limit = limitParam(params);
  return adminJson('OPERATOR', () =>
    listBackofficePlayers(getPool(), {
      ...(cursor ? { cursor } : {}),
      ...(limit ? { limit } : {}),
    }),
  );
}
