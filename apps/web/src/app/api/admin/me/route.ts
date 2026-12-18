import { isRole } from '@/server/backoffice-roles';
import { requireBackofficeApi } from '@/server/backoffice-session';

export async function GET(request: Request): Promise<Response> {
  const required = new URL(request.url).searchParams.get('require');
  const guard = await requireBackofficeApi(isRole(required) ? required : 'OPERATOR');
  if ('response' in guard) return guard.response;
  return Response.json(guard.user);
}
