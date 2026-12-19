import { describe, expect, it } from 'vitest';
import {
  MAX_OWNED_PLAYERS,
  ownedPlayers,
  playerSessionCookie,
  playerSessionSecret,
  PLAYER_SESSION_COOKIE,
} from './player-session';

const SECRET = 'a-test-secret-of-32-characters!!';

/** The Cookie request header a browser would send back for a Set-Cookie value. */
const cookieHeader = (setCookie: string) => setCookie.split(';')[0] ?? '';

describe('player session cookie', () => {
  it('round-trips the owned player ids', () => {
    const set = playerSessionCookie(['demo-aaaa', 'demo-bbbb'], SECRET, false);
    expect(ownedPlayers(cookieHeader(set), SECRET)).toEqual(['demo-aaaa', 'demo-bbbb']);
  });

  it('is httpOnly, SameSite=Lax, scoped to the player API, and Secure over https', () => {
    const set = playerSessionCookie(['demo-aaaa'], SECRET, true);
    expect(set.startsWith(`${PLAYER_SESSION_COOKIE}=`)).toBe(true);
    expect(set).toContain('HttpOnly');
    expect(set).toContain('SameSite=Lax');
    expect(set).toContain('Path=/api/player');
    expect(set).toContain('Secure');
    expect(playerSessionCookie(['demo-aaaa'], SECRET, false)).not.toContain('Secure');
  });

  it('keeps only the newest players', () => {
    const ids = Array.from({ length: MAX_OWNED_PLAYERS + 5 }, (_, i) => `demo-${String(i)}`);
    const owned = ownedPlayers(cookieHeader(playerSessionCookie(ids, SECRET, false)), SECRET);
    expect(owned).toHaveLength(MAX_OWNED_PLAYERS);
    expect(owned.at(-1)).toBe(ids.at(-1));
  });

  it('ignores missing, tampered or foreign-signed cookies', () => {
    const header = cookieHeader(playerSessionCookie(['demo-aaaa'], SECRET, false));
    const tampered = header.replace('demo-aaaa', 'demo-zzzz');
    expect(ownedPlayers(null, SECRET)).toEqual([]);
    expect(ownedPlayers('other=1', SECRET)).toEqual([]);
    expect(ownedPlayers(tampered, SECRET)).toEqual([]);
    expect(ownedPlayers(header, 'another-secret-of-32-characters!')).toEqual([]);
    expect(ownedPlayers(`${PLAYER_SESSION_COOKIE}=garbage`, SECRET)).toEqual([]);
  });

  it('finds the cookie among others', () => {
    const header = cookieHeader(playerSessionCookie(['demo-aaaa'], SECRET, false));
    expect(ownedPlayers(`a=1; ${header}; b=2`, SECRET)).toEqual(['demo-aaaa']);
  });
});

describe('playerSessionSecret', () => {
  it('uses PLAYER_SESSION_SECRET when it has 16+ characters', () => {
    expect(playerSessionSecret({ PLAYER_SESSION_SECRET: SECRET })).toBe(SECRET);
  });

  it('fails closed on Vercel without a valid secret', () => {
    expect(playerSessionSecret({ VERCEL_ENV: 'production' })).toBeUndefined();
    expect(playerSessionSecret({ VERCEL_ENV: 'preview', PLAYER_SESSION_SECRET: 'short' })).toBe(
      undefined,
    );
  });

  it('falls back to a development secret off Vercel', () => {
    expect(playerSessionSecret({})).toEqual(expect.any(String));
  });
});
