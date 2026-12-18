import { listDecisions, type DecisionFilters } from '@gannar/db';
import { adminJson, limitParam } from '@/server/admin-route';
import { getPool } from '@/server/runtime';

export function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const filters: DecisionFilters = {};
  const cursor = params.get('cursor');
  const playerId = params.get('playerId');
  const outcome = params.get('outcome');
  const limit = limitParam(params);
  if (cursor) filters.cursor = cursor;
  if (playerId) filters.playerId = playerId;
  if (outcome === 'ACCEPTED' || outcome === 'REJECTED') filters.outcome = outcome;
  if (limit) filters.limit = limit;
  return adminJson('OPERATOR', () => listDecisions(getPool(), filters));
}
