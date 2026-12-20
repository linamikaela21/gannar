import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@gannar/db/testing';
import type { DemoMatchView } from './player-bff';
import {
  demoSchedule,
  handlePlayer,
  playerLimits,
  type PlayerAction,
  type PlayerDeps,
} from './player-handler';

const KEY = 'test-provider-key-123';
// 12:00:30 → matches kick off at 12:01 … 12:05, live for 3 min.
const T0 = new Date('2030-01-01T12:00:30Z');
let db: TestDb;
let deps: PlayerDeps;
let clock = T0;
const deferred: (() => Promise<unknown>)[] = [];
let selections: { eventId: string; market: string }[] = [];

type MatchesBody = { now: string; matches: DemoMatchView[] };

beforeAll(async () => {
  db = await createTestDb(10);
  deps = {
    pool: db.pool,
    sessionSecret: 'a-test-secret-of-32-characters!!',
    apiKeySha256: createHash('sha256').update(KEY).digest('hex'),
    limits: { createPerHour: 1000, betsPerMinute: 1000 },
    schedule: { slotSec: 60, leadSec: 300, liveSec: 180 },
    now: () => clock,
    defer: (task) => deferred.push(task),
    log: () => undefined,
  };
  const body = (await (await browser()({ kind: 'matches' })).json()) as MatchesBody;
  const [m] = body.matches;
  selections = [{ eventId: m?.eventId ?? '', market: m?.markets[0]?.market ?? '' }];
});
afterAll(async () => {
  await db.close();
});

/** A minimal browser: keeps the session cookie between calls, like `fetch` in the front. */
function browser(ip = '198.51.100.1', d: () => PlayerDeps = () => deps) {
  let cookie = '';
  return async (action: PlayerAction, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await handlePlayer(
      action,
      new Request('https://gannar.test/api/player', {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': `${ip}, 10.0.0.1`,
          ...(cookie ? { cookie } : {}),
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      d(),
    );
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0] ?? '';
    return res;
  };
}

const create = async (call: ReturnType<typeof browser>) => {
  const res = await call({ kind: 'create' }, { displayName: 'Ana' });
  expect(res.status).toBe(200);
  return ((await res.json()) as { id: string }).id;
};

describe('player isolation (H-2)', () => {
  it('lists only the players this browser created', async () => {
    const alice = browser();
    const bob = browser();
    const a = await create(alice);
    const b = await create(bob);

    const list = (await (await alice({ kind: 'list' })).json()) as { id: string }[];
    expect(list.map((p) => p.id)).toEqual([a]);
    expect(list.map((p) => p.id)).not.toContain(b);
    expect(await (await browser()({ kind: 'list' })).json()).toEqual([]);
  });

  it("refuses to show or bet as another browser's player", async () => {
    const alice = browser();
    const mallory = browser();
    const a = await create(alice);
    await create(mallory);

    expect((await alice({ kind: 'view', playerId: a })).status).toBe(200);
    expect((await mallory({ kind: 'view', playerId: a })).status).toBe(404);

    const stolen = await mallory({ kind: 'bet' }, { playerId: a, stake: '1.00', selections });
    expect(stolen.status).toBe(404);
    const bets = await db.pool.query('SELECT 1 FROM bets WHERE player_id = $1', [a]);
    expect(bets.rowCount).toBe(0);

    const placed = await alice({ kind: 'bet' }, { playerId: a, stake: '1.00', selections });
    expect(placed.status).toBe(200);
  });

  it('ignores a forged session cookie', async () => {
    const alice = browser();
    const a = await create(alice);
    const forged = await browser()({ kind: 'view', playerId: a }, undefined, {
      cookie: `gannar_players=${a}.forged`,
    });
    expect(forged.status).toBe(404);
  });

  it('fails closed without a session secret', async () => {
    const call = browser('198.51.100.2', () => ({ ...deps, sessionSecret: undefined }));
    expect((await call({ kind: 'list' })).status).toBe(503);
    expect((await call({ kind: 'create' }, {})).status).toBe(503);
  });
});

describe('rate limiting (H-2)', () => {
  it('caps player creation per IP, except for the authenticated provider', async () => {
    const limited = () => ({ ...deps, limits: { createPerHour: 2, betsPerMinute: 1000 } });
    const call = browser('203.0.113.10', limited);
    expect((await call({ kind: 'create' }, {})).status).toBe(200);
    expect((await call({ kind: 'create' }, {})).status).toBe(200);
    const refused = await call({ kind: 'create' }, {});
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);

    expect((await browser('203.0.113.11', limited)({ kind: 'create' }, {})).status).toBe(200);
    const provider = await call({ kind: 'create' }, {}, { 'x-api-key': KEY });
    expect(provider.status).toBe(200);
  });

  it('caps bets per IP', async () => {
    const call = browser('203.0.113.20', () => ({
      ...deps,
      limits: { createPerHour: 1000, betsPerMinute: 1 },
    }));
    const id = await create(call);
    const body = { playerId: id, stake: '1.00', selections };
    expect((await call({ kind: 'bet' }, body)).status).toBe(200);
    expect((await call({ kind: 'bet' }, body)).status).toBe(429);
  });
});

describe('matches', () => {
  it('lists the matches for anyone, with the server time, and closes bets at kick-off', async () => {
    const call = browser('198.51.100.30');
    const body = (await (await call({ kind: 'matches' })).json()) as MatchesBody;
    expect(body.now).toBe(T0.toISOString());
    expect(body.matches[0]).toMatchObject({ state: 'UPCOMING', isLive: false });

    const id = await create(call);
    clock = new Date('2030-01-01T12:01:10Z'); // the first match kicked off at 12:01
    try {
      const late = await call({ kind: 'bet' }, { playerId: id, stake: '1.00', selections });
      expect(late.status).toBe(409);
      expect(((await late.json()) as { error: string }).error).toMatch(/ya empezó/);
    } finally {
      clock = T0;
    }
  });

  it('runs the worker in the background when a match has ended without a result', async () => {
    const call = browser('198.51.100.31');
    deferred.length = 0;
    await call({ kind: 'matches' });
    expect(deferred).toHaveLength(0);

    clock = new Date('2030-01-01T12:04:05Z'); // the 12:01 match ended at 12:04
    try {
      await call({ kind: 'matches' });
      expect(deferred).toHaveLength(1);
      await deferred[0]?.();
    } finally {
      clock = T0;
    }
    const { rows } = await db.pool.query<{ outcome: string | null }>(
      'SELECT outcome FROM demo_matches WHERE event_id = $1',
      [selections[0]?.eventId],
    );
    expect(rows[0]?.outcome).toMatch(/^(HOME|DRAW|AWAY)$/);
  });
});

describe('demoSchedule', () => {
  it('defaults to a match every minute, 5 min ahead, 3 min live; overridable for tests', () => {
    expect(demoSchedule({})).toEqual({ slotSec: 60, leadSec: 300, liveSec: 180 });
    expect(demoSchedule({ DEMO_SLOT_SEC: '10', DEMO_LEAD_SEC: '30', DEMO_LIVE_SEC: 'x' })).toEqual({
      slotSec: 10,
      leadSec: 30,
      liveSec: 180,
    });
  });
});

describe('playerLimits', () => {
  it('reads positive integers from the environment, with defaults', () => {
    expect(playerLimits({})).toEqual({ createPerHour: 20, betsPerMinute: 60 });
    expect(
      playerLimits({ PLAYER_CREATE_LIMIT_PER_HOUR: '5', PLAYER_BET_LIMIT_PER_MINUTE: 'x' }),
    ).toEqual({ createPerHour: 5, betsPerMinute: 60 });
  });
});
