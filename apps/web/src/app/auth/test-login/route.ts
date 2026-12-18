import { NextResponse } from 'next/server';
import { authMode, isRole } from '@/server/backoffice-roles';
import { TEST_ROLE_COOKIE } from '@/server/backoffice-session';

/** AUTH_MODE=test only: stores the picked role in a cookie. Never mounted with Auth0. */
export async function POST(request: Request): Promise<Response> {
  if (authMode(process.env) !== 'test') return new Response(null, { status: 404 });
  const form = await request.formData();
  const role = form.get('role');
  const returnTo = form.get('returnTo');
  if (!isRole(role)) return new Response(null, { status: 400 });
  const target =
    typeof returnTo === 'string' && returnTo.startsWith('/') && !returnTo.startsWith('//')
      ? returnTo
      : '/backoffice';
  const res = NextResponse.redirect(new URL(target, request.url), 303);
  res.cookies.set(TEST_ROLE_COOKIE, role, { httpOnly: true, sameSite: 'lax', path: '/' });
  return res;
}
