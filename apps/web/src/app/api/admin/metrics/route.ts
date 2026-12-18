import { backofficeMetrics } from '@gannar/db';
import { adminJson } from '@/server/admin-route';
import { getPool } from '@/server/runtime';

export function GET(): Promise<Response> {
  return adminJson('OPERATOR', () => backofficeMetrics(getPool()));
}
