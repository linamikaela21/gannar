import { filterDefaultIdTokenClaims } from '@auth0/nextjs-auth0/server';

/** Custom claim written by the Auth0 post-login Action (namespaced, as Auth0 requires). */
export const ROLES_CLAIM = 'https://gannar.app/roles';

export const ROLES = ['OPERATOR', 'ADMIN'] as const;
export type Role = (typeof ROLES)[number];

// OPERATOR: sees players, decisions, metrics and the rules (read only), and runs the simulator.
// ADMIN: everything OPERATOR can, plus publishing rule versions and fixing a player's risk
// level. There is no demo reset: the ledger is append-only and is never rewritten.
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

/**
 * Claims stored in the session cookie: the SDK's default profile claims plus the roles claim,
 * which the SDK would otherwise drop (it keeps only standard claims unless told otherwise).
 */
export function sessionClaims(claims: Record<string, unknown>): Record<string, unknown> {
  const kept: Record<string, unknown> = { ...filterDefaultIdTokenClaims(claims) };
  if (ROLES_CLAIM in claims) kept[ROLES_CLAIM] = claims[ROLES_CLAIM];
  return kept;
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
