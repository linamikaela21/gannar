import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateMatches, type Match } from '@gannar/core';
import { createTestDb, type TestDb } from '@gannar/db/testing';
import { handlePlayer, playerLimits, type PlayerAction, type PlayerDeps } from './player-handler';

const KEY = 'test-provider-key-123';
let db: TestDb;
let deps: PlayerDeps;
const [m] = generateMatches(321) as [Match];
const offer = m.markets[0];
const selections = [{ eventId: m.eventId, market: offer?.market ?? '' }];

beforeAll(async () => {
  db = await createTestDb(10);
  deps = {
    pool: db.pool,
    sessionSecret: 'a-test-secret-of-32-characters!!',
    apiKeySha256: createHash('sha256').update(KEY).digest('hex'),
    limits: { createPerHour: 1000, betsPerMinute: 1000 },
    log: () => undefined,
  };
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

  it("refuses to show, bet as or finish another browser's player", async () => {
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
    const { reserveId } = (await placed.json()) as { reserveId: string };
    expect((await mallory({ kind: 'finish', reserveId }, { playerId: a })).status).toBe(404);
    expect((await alice({ kind: 'finish', reserveId }, { playerId: a })).status).toBe(200);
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

  it('caps bets and finishes per IP', async () => {
    const call = browser('203.0.113.20', () => ({
      ...deps,
      limits: { createPerHour: 1000, betsPerMinute: 1 },
    }));
    const id = await create(call);
    // Another match: the one in `selections` was finished above, so it takes no new bets.
    const [other] = generateMatches(322) as [Match];
    const fresh = [{ eventId: other.eventId, market: other.markets[0]?.market ?? '' }];
    const body = { playerId: id, stake: '1.00', selections: fresh };
    expect((await call({ kind: 'bet' }, body)).status).toBe(200);
    expect((await call({ kind: 'bet' }, body)).status).toBe(429);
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
