import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Session of the player demo: an httpOnly cookie, signed with HMAC-SHA256, listing the demo
 * players this browser created. The player API only acts on those players, so nobody can read
 * or bet as a player they did not create. No accounts: losing the cookie loses the players.
 */
export const PLAYER_SESSION_COOKIE = 'gannar_players';
export const MAX_OWNED_PLAYERS = 20;

const MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
/** Off Vercel only (local dev, E2E, the load stack): never protects a real deployment. */
const DEV_SECRET = 'gannar-local-development-player-session';

const sign = (payload: string, secret: string): string =>
  createHmac('sha256', secret).update(payload).digest('base64url');

/** The Set-Cookie value granting access to `ids` (the newest MAX_OWNED_PLAYERS are kept). */
export function playerSessionCookie(
  ids: readonly string[],
  secret: string,
  secure: boolean,
): string {
  const payload = ids.slice(-MAX_OWNED_PLAYERS).join(':');
  return [
    `${PLAYER_SESSION_COOKIE}=${payload}.${sign(payload, secret)}`,
    'Path=/api/player',
    `Max-Age=${String(MAX_AGE_SECONDS)}`,
    'HttpOnly',
    'SameSite=Lax',
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}

/** Player ids from the Cookie header; [] when absent or not signed with `secret`. */
export function ownedPlayers(cookieHeader: string | null, secret: string): string[] {
  const value = (cookieHeader ?? '')
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${PLAYER_SESSION_COOKIE}=`))
    ?.slice(PLAYER_SESSION_COOKIE.length + 1);
  const dot = value?.lastIndexOf('.') ?? -1;
  if (!value || dot < 0) return [];
  const payload = value.slice(0, dot);
  const given = Buffer.from(value.slice(dot + 1));
  const expected = Buffer.from(sign(payload, secret));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return [];
  return payload ? payload.split(':') : [];
}

/**
 * PLAYER_SESSION_SECRET (16+ characters). On Vercel (production or preview) a missing or short
 * secret returns undefined and the player API refuses to serve (fails closed).
 */
export function playerSessionSecret(env: Record<string, string | undefined>): string | undefined {
  const secret = env.PLAYER_SESSION_SECRET;
  if (secret && secret.length >= 16) return secret;
  return env.VERCEL_ENV ? undefined : DEV_SECRET;
}
