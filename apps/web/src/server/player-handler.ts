import { randomUUID } from 'node:crypto';
import { DEMO_SCHEDULE, type DemoSchedule } from '@gannar/core';
import { hitRateLimit, type RateLimitRule, runWorkerTick, settleDemoMatches } from '@gannar/db';
import type pg from 'pg';
import {
  createDemoPlayer,
  getPlayerView,
  listMatches,
  listPlayers,
  placeBet,
  PlayerError,
  readJson,
} from './player-bff';
import { ownedPlayers, playerSessionCookie } from './player-session';
import { isAuthorized } from './provider-handler';

/**
 * HTTP adapter of the player demo API. Every call is scoped to the players this browser created
 * (signed session cookie), and creation and betting are rate limited per client IP, so the public
 * demo cannot read other players, bet as them, or mint unlimited funded players.
 */
export type PlayerAction =
  | { kind: 'matches' }
  | { kind: 'list' }
  | { kind: 'create' }
  | { kind: 'view'; playerId: string }
  | { kind: 'bet' };

export interface PlayerLimits {
  /** New players per client IP per hour (the authenticated provider is exempt). */
  createPerHour: number;
  /** Bets per client IP per minute. */
  betsPerMinute: number;
}

export interface PlayerDeps {
  pool: pg.Pool;
  /** From playerSessionSecret; undefined → every call answers 503 (fails closed). */
  sessionSecret: string | undefined;
  /** Hex SHA-256 of the provider API key, which lifts the creation limit (k6, CLI simulator). */
  apiKeySha256: string | undefined;
  limits: PlayerLimits;
  schedule: DemoSchedule;
  /** Server clock: the only source of a match's state. */
  now: () => Date;
  /** Runs work after the response (Next.js `after`); the worker and the cron cover it too. */
  defer: (task: () => Promise<unknown>) => void;
  log: (event: Record<string, unknown>) => void;
}

const positive = (raw: string | undefined, fallback: number): number => {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
};

export function playerLimits(env: Record<string, string | undefined>): PlayerLimits {
  return {
    createPerHour: positive(env.PLAYER_CREATE_LIMIT_PER_HOUR, 20),
    betsPerMinute: positive(env.PLAYER_BET_LIMIT_PER_MINUTE, 60),
  };
}

/** Demo match timing; the env overrides exist so E2E can play a whole match in seconds. */
export function demoSchedule(env: Record<string, string | undefined>): DemoSchedule {
  return {
    slotSec: positive(env.DEMO_SLOT_SEC, DEMO_SCHEDULE.slotSec),
    leadSec: positive(env.DEMO_LEAD_SEC, DEMO_SCHEDULE.leadSec),
    liveSec: positive(env.DEMO_LIVE_SEC, DEMO_SCHEDULE.liveSec),
  };
}

/** Client IP: the first X-Forwarded-For hop, which Vercel (and the local nginx) set. */
function clientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || request.headers.get('x-real-ip') || 'unknown';
}

class RateLimited extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super('Demasiadas solicitudes, probá en un rato');
  }
}

async function limit(pool: pg.Pool, rule: RateLimitRule): Promise<void> {
  const res = await hitRateLimit(pool, rule);
  if (!res.allowed) throw new RateLimited(res.retryAfterSeconds);
}

/** Unknown and foreign players look the same, so the API does not reveal which ids exist. */
function requireOwned(owned: readonly string[], playerId: unknown): string {
  if (typeof playerId !== 'string' || !owned.includes(playerId)) {
    throw new PlayerError('Jugador inexistente', 404);
  }
  return playerId;
}

export async function handlePlayer(
  action: PlayerAction,
  request: Request,
  deps: PlayerDeps,
): Promise<Response> {
  const secret = deps.sessionSecret;
  if (!secret) {
    deps.log({ level: 'error', msg: 'PLAYER_SESSION_SECRET missing: player API disabled' });
    return Response.json({ error: 'Servicio no disponible' }, { status: 503 });
  }
  const owned = ownedPlayers(request.headers.get('cookie'), secret);
  const ip = clientIp(request);
  const headers = new Headers();

  try {
    const body = await (async (): Promise<unknown> => {
      switch (action.kind) {
        case 'matches': {
          const now = deps.now();
          const res = await listMatches(deps.pool, now, deps.schedule);
          // A match ended without a result: settle and pay it now instead of waiting for the cron.
          if (res.due) {
            deps.defer(async () => {
              await settleDemoMatches(deps.pool, now);
              await runWorkerTick(deps.pool, {
                owner: `matches-${randomUUID()}`,
                batch: 200,
                leaseSec: 30,
                concurrency: 4,
              });
            });
          }
          return { now: res.now, matches: res.matches };
        }
        case 'list':
          return listPlayers(deps.pool, owned);
        case 'view':
          return getPlayerView(deps.pool, requireOwned(owned, action.playerId));
        case 'create': {
          const input = await readJson<{ displayName?: unknown }>(request);
          if (!isAuthorized(request, deps.apiKeySha256)) {
            await limit(deps.pool, {
              bucket: `player-create:${ip}`,
              limit: deps.limits.createPerHour,
              windowSeconds: 3600,
            });
          }
          const name =
            typeof input.displayName === 'string' ? input.displayName.slice(0, 60) : undefined;
          const created = await createDemoPlayer(deps.pool, name);
          const secure = new URL(request.url).protocol === 'https:';
          headers.set('set-cookie', playerSessionCookie([...owned, created.id], secret, secure));
          return created;
        }
        case 'bet': {
          const input = await readJson<Record<string, unknown>>(request);
          const playerId = requireOwned(owned, input.playerId);
          await limit(deps.pool, {
            bucket: `player-bet:${ip}`,
            limit: deps.limits.betsPerMinute,
            windowSeconds: 60,
          });
          // Shape checks only; placeBet and the reserve use case validate the values.
          return placeBet(
            deps.pool,
            {
              playerId,
              stake: typeof input.stake === 'string' ? input.stake : '',
              selections: Array.isArray(input.selections) ? (input.selections as never[]) : [],
            },
            deps.now(),
          );
        }
      }
    })();
    return Response.json(body, { headers });
  } catch (err) {
    if (err instanceof RateLimited) {
      return Response.json(
        { error: err.message },
        { status: 429, headers: { 'retry-after': String(err.retryAfterSeconds) } },
      );
    }
    if (err instanceof PlayerError) {
      return Response.json({ error: err.message }, { status: err.status });
    }
    deps.log({ level: 'error', msg: 'player api failed', action: action.kind, error: String(err) });
    return Response.json({ error: 'Servicio no disponible, reintentá' }, { status: 503 });
  }
}
