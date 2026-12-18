import type { Role } from './backoffice-roles';
import { requireBackofficeApi, type BackofficeUser } from './backoffice-session';
import { log } from './runtime';

/**
 * Back office API handler: role guard (401/403), JSON body, and errors mapped without leaking
 * internals. `work` may return its own Response (e.g. a 400 with validation errors). A bad cursor or filter is the caller's fault (400); anything else is a 503.
 */
export async function adminJson(
  role: Role,
  work: (user: BackofficeUser) => Promise<unknown>,
): Promise<Response> {
  const guard = await requireBackofficeApi(role);
  if ('response' in guard) return guard.response;
  try {
    const body = await work(guard.user);
    if (body instanceof Response) return body;
    if (body === undefined) return Response.json({ error: 'NOT_FOUND' }, { status: 404 });
    return Response.json(body, { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    if (err instanceof Error && /invalid cursor/i.test(err.message)) {
      return Response.json({ error: 'INVALID_CURSOR' }, { status: 400 });
    }
    log({ level: 'error', msg: 'admin api failed', error: String(err) });
    return Response.json({ error: 'TEMPORARILY_UNAVAILABLE' }, { status: 503 });
  }
}

/** Page size from `?limit=`, left to the read model to clamp. */
export function limitParam(params: URLSearchParams): number | undefined {
  const n = Number(params.get('limit'));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}
