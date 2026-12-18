/** Custom claim written by the Auth0 post-login Action (namespaced, as Auth0 requires). */
export const ROLES_CLAIM = 'https://gannar.app/roles';

export const ROLES = ['OPERATOR', 'ADMIN'] as const;
export type Role = (typeof ROLES)[number];

// ADMIN can do everything OPERATOR can, plus rotate the provider key and reset demo data.
const GRANTS: Record<Role, readonly Role[]> = {
  OPERATOR: ['OPERATOR'],
  ADMIN: ['OPERATOR', 'ADMIN'],
};

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export function rolesFromClaims(claims: Record<string, unknown> | undefined): Role[] {
  const raw = claims?.[ROLES_CLAIM];
  return Array.isArray(raw) ? raw.filter(isRole) : [];
}

export function hasRole(roles: readonly Role[], required: Role): boolean {
  return roles.some((r) => GRANTS[r].includes(required));
}

export type AuthMode = 'auth0' | 'test';

/** AUTH_MODE=test (E2E only) replaces Auth0 with a role picker; never allowed in production. */
export function authMode(env: Record<string, string | undefined>): AuthMode {
  if (env.AUTH_MODE !== 'test') return 'auth0';
  if (env.VERCEL_ENV === 'production') {
    throw new Error('AUTH_MODE=test is not allowed in production');
  }
  return 'test';
}
