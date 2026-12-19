import { handleHealth } from '../../../server/health-handler';
import { getPool } from '../../../server/runtime';

export const dynamic = 'force-dynamic';

export function GET(request: Request): Promise<Response> {
  const deep = new URL(request.url).searchParams.has('deep');
  return handleHealth(request, { pool: deep ? getPool() : undefined });
}
