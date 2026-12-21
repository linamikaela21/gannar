import 'server-only';
import { Auth0Client } from '@auth0/nextjs-auth0/server';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import {
  authMode,
  hasRole,
  isRole,
  rolesFromClaims,
  sessionClaims,
  type Role,
} from './backoffice-roles';

/** Cookie used only with AUTH_MODE=test (E2E): holds the role picked on the fake login page. */
export const TEST_ROLE_COOKIE = 'gannar_test_role';

export interface BackofficeUser {
  /** Stable identity (Auth0 subject): recorded with every audited change. */
  id: string;
  /** Display name; may change, so audits keep `id` next to it. */
  name: string;
  roles: Role[];
}

const g = globalThis as typeof globalThis & { __gannarAuth0?: Auth0Client };

/** Created on first use: reads AUTH0_DOMAIN, AUTH0_CLIENT_ID, AUTH0_CLIENT_SECRET, AUTH0_SECRET, APP_BASE_URL. */
export function getAuth0(): Auth0Client {
  g.__gannarAuth0 ??= new Auth0Client({
    signInReturnToPath: '/backoffice',
    // Without this hook the SDK strips the custom roles claim from the session.
    beforeSessionSaved: (session) => {
      return Promise.resolve({
        ...session,
        user: { ...sessionClaims(session.user), sub: session.user.sub },
      });
    },
  });
  return g.__gannarAuth0;
}

export async function getBackofficeUser(): Promise<BackofficeUser | null> {
  if (authMode(process.env) === 'test') {
    const role = (await cookies()).get(TEST_ROLE_COOKIE)?.value;
    return isRole(role)
      ? { id: `test|${role.toLowerCase()}`, name: `test-${role.toLowerCase()}`, roles: [role] }
      : null;
  }
  const session = await getAuth0().getSession();
  if (!session) return null;
  const { user } = session;
  return {
    id: user.sub,
    name: user.email ?? user.name ?? user.sub,
    roles: rolesFromClaims(user),
  };
}

/** Page guard: no session → login (coming back to `path`); returns whether the role is granted. */
export async function requireBackofficePage(
  path: string,
  role: Role,
): Promise<{ user: BackofficeUser; allowed: boolean }> {
  const user = await getBackofficeUser();
  if (!user) redirect(`/auth/login?returnTo=${encodeURIComponent(path)}`);
  return { user, allowed: hasRole(user.roles, role) };
}

/** API guard: 401 without session, 403 without the role. */
export async function requireBackofficeApi(
  role: Role,
): Promise<{ user: BackofficeUser } | { response: Response }> {
  const user = await getBackofficeUser();
  if (!user) return { response: Response.json({ error: 'UNAUTHENTICATED' }, { status: 401 }) };
  if (!hasRole(user.roles, role)) {
    return { response: Response.json({ error: 'FORBIDDEN', required: role }, { status: 403 }) };
  }
  return { user };
}
