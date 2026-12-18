import { NextResponse, type NextRequest } from 'next/server';
import { authMode } from './server/backoffice-roles';
import { getAuth0 } from './server/backoffice-session';

/** Mounts the Auth0 routes (/auth/login, /auth/callback, /auth/logout) and rolls the session. */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  if (authMode(process.env) === 'test') return NextResponse.next();
  return getAuth0().middleware(request);
}

export const config = {
  // Only the back office uses sessions: the provider API and the player front stay untouched.
  matcher: ['/auth/:path*', '/backoffice/:path*', '/backoffice', '/api/admin/:path*'],
};
