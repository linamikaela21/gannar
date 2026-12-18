import { describe, expect, it } from 'vitest';
import { ROLES_CLAIM, authMode, hasRole, rolesFromClaims, sessionClaims } from './backoffice-roles';

describe('rolesFromClaims', () => {
  it('reads the known roles from the namespaced custom claim', () => {
    expect(rolesFromClaims({ [ROLES_CLAIM]: ['OPERATOR'] })).toEqual(['OPERATOR']);
    expect(rolesFromClaims({ [ROLES_CLAIM]: ['ADMIN', 'OPERATOR'] })).toEqual([
      'ADMIN',
      'OPERATOR',
    ]);
  });

  it('ignores unknown roles and malformed claims', () => {
    expect(rolesFromClaims({ [ROLES_CLAIM]: ['root', 42, 'OPERATOR'] })).toEqual(['OPERATOR']);
    expect(rolesFromClaims({ [ROLES_CLAIM]: 'ADMIN' })).toEqual([]);
    expect(rolesFromClaims({ roles: ['ADMIN'] })).toEqual([]);
    expect(rolesFromClaims(undefined)).toEqual([]);
  });
});

describe('hasRole', () => {
  it('ADMIN includes every OPERATOR permission', () => {
    expect(hasRole(['ADMIN'], 'OPERATOR')).toBe(true);
    expect(hasRole(['ADMIN'], 'ADMIN')).toBe(true);
  });

  it('OPERATOR is not ADMIN and no role grants nothing', () => {
    expect(hasRole(['OPERATOR'], 'OPERATOR')).toBe(true);
    expect(hasRole(['OPERATOR'], 'ADMIN')).toBe(false);
    expect(hasRole([], 'OPERATOR')).toBe(false);
  });
});

describe('authMode', () => {
  it('defaults to auth0', () => {
    expect(authMode({})).toBe('auth0');
  });

  it('allows the test mode outside production', () => {
    expect(authMode({ AUTH_MODE: 'test' })).toBe('test');
    expect(authMode({ AUTH_MODE: 'test', VERCEL_ENV: 'preview' })).toBe('test');
  });

  it('refuses the test mode in production', () => {
    expect(() => authMode({ AUTH_MODE: 'test', VERCEL_ENV: 'production' })).toThrow(/production/);
  });
});

describe('sessionClaims', () => {
  // The Auth0 SDK drops non-standard claims from the session unless we keep them explicitly.
  it('keeps the default profile claims and the roles claim, drops the rest', () => {
    const claims = {
      sub: 'auth0|1',
      name: 'Ana',
      email: 'ana@example.com',
      [ROLES_CLAIM]: ['OPERATOR'],
      iss: 'https://tenant.auth0.com/',
      nonce: 'x',
    };
    expect(sessionClaims(claims)).toEqual({
      sub: 'auth0|1',
      name: 'Ana',
      email: 'ana@example.com',
      [ROLES_CLAIM]: ['OPERATOR'],
    });
  });

  it('works when the roles claim is missing', () => {
    expect(sessionClaims({ sub: 'auth0|1' })).toEqual({ sub: 'auth0|1' });
  });
});
