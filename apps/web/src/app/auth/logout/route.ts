import { NextResponse } from 'next/server';
import { authMode } from '@/server/backoffice-roles';
import { TEST_ROLE_COOKIE } from '@/server/backoffice-session';

/** AUTH_MODE=test only: with Auth0 the proxy answers /auth/logout before this route. */
export function GET(request: Request): Response {
  if (authMode(process.env) !== 'test') return new Response(null, { status: 404 });
  const res = NextResponse.redirect(new URL('/', request.url));
  res.cookies.delete(TEST_ROLE_COOKIE);
  return res;
}
