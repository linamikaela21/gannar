import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DemoSchedule, generateMatches, type Match } from '@gannar/core';
import { settleDemoMatches } from '@gannar/db';
import { createTestDb, type TestDb } from '@gannar/db/testing';
import {
  createDemoPlayer,
  type DemoMatchView,
  getPlayerView,
  listMatches,
  listPlayers,
  placeBet,
  PlayerError,
} from './player-bff';

const S: DemoSchedule = { slotSec: 60, leadSec: 300, liveSec: 180 };
// 12:00:30 → matches kick off at 12:01 … 12:05, live for 3 min.
const T0 = new Date('2030-01-01T12:00:30Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);

let db: TestDb;
let m1: DemoMatchView;
let m2: DemoMatchView;
beforeAll(async () => {
  db = await createTestDb(10);
  const { matches } = await listMatches(db.pool, T0, S);
  [m1, m2] = matches as [DemoMatchView, DemoMatchView];
});
afterAll(async () => {
  await db.close();
});

const pick = (m: DemoMatchView, outcome = 'HOME') => {
  const k = m.markets.find((x) => x.outcome === outcome);
  if (!k) throw new Error(`no open ${outcome} market on ${m.eventId}`);
  return { eventId: m.eventId, market: k.market, odds: k.odds, isLive: m.isLive };
};

async function matchAt(eventId: string, now: Date): Promise<DemoMatchView> {
  const m = (await listMatches(db.pool, now, S)).matches.find((x) => x.eventId === eventId);
  if (!m) throw new Error(`no match ${eventId}`);
  return m;
}

describe('demo players', () => {
  it('creates a player with the demo balance and lists it', async () => {
    const { id } = await createDemoPlayer(db.pool, 'Ana');
    const players = await listPlayers(db.pool, [id]);
    expect(players[0]).toMatchObject({
      id,
      displayName: 'Ana',
      available: '1000.00',
      reserved: '0.00',
    });
    const view = await getPlayerView(db.pool, id);
    expect(view).toMatchObject({ id, currency: 'USD', available: '1000.00', activity: [] });
  });

  it('reports unknown players', async () => {
    await expect(getPlayerView(db.pool, 'nope')).rejects.toBeInstanceOf(PlayerError);
  });
});

describe('listMatches: the state comes from the server clock', () => {
  it('offers the upcoming matches with their pre-match markets', async () => {
    const res = await listMatches(db.pool, T0, S);
    expect(res.now).toBe(T0.toISOString());
    expect(res.due).toBe(false);
    expect(res.matches.map((m) => m.startsAt)).toEqual([
      '2030-01-01T12:01:00.000Z',
      '2030-01-01T12:02:00.000Z',
      '2030-01-01T12:03:00.000Z',
      '2030-01-01T12:04:00.000Z',
      '2030-01-01T12:05:00.000Z',
    ]);
    expect(res.matches[0]).toMatchObject({ state: 'UPCOMING', isLive: false, outcome: null });
    expect(res.matches[0]?.markets.map((k) => k.market)).toEqual([
      '1X2:HOME',
      '1X2:DRAW',
      '1X2:AWAY',
    ]);
  });

  it('a live match offers only live markets; new matches keep opening', async () => {
    const res = await listMatches(db.pool, at(2), S); // 12:02:30
    const live = res.matches.find((m) => m.eventId === m1.eventId);
    expect(live).toMatchObject({ state: 'LIVE', isLive: true });
    expect(live?.markets.map((k) => k.market)).toEqual([
      'LIVE:1X2:HOME',
      'LIVE:1X2:DRAW',
      'LIVE:1X2:AWAY',
    ]);
    expect(res.matches.at(-1)?.startsAt).toBe('2030-01-01T12:07:00.000Z');
  });

  it('a finished match offers nothing, asks for settlement, then shows its result', async () => {
    const ended = await listMatches(db.pool, at(3.6), S); // 12:04:06, the 12:01 match ended
    expect(ended.matches.find((m) => m.eventId === m1.eventId)).toMatchObject({
      state: 'FINISHED',
      markets: [],
      outcome: null,
    });
    expect(ended.due).toBe(true);
    await settleDemoMatches(db.pool, at(3.6), { draw: () => 'AWAY' });
    const settled = await listMatches(db.pool, at(3.6), S);
    expect(settled.due).toBe(false);
    expect(settled.matches.find((m) => m.eventId === m1.eventId)?.outcome).toBe('AWAY');
  });
});

describe('placeBet', () => {
  it('reserves and debits an accepted bet through the provider use cases', async () => {
    const { id } = await createDemoPlayer(db.pool);
    const sel = [pick(m1), pick(m2)];
    const res = await placeBet(db.pool, { playerId: id, stake: '10.00', selections: sel }, T0);

    expect(res.status).toBe('ACCEPTED');
    expect(res.available).toBe('990.00');
    const view = await getPlayerView(db.pool, id);
    expect(view.reserved).toBe('0.00');
    const bet = view.activity[0];
    expect(bet).toMatchObject({ reserveId: res.reserveId, status: 'DEBITED', stake: '10.00' });
    // potential payout = stake × Π odds, rounded down
    const expected = Math.floor(10 * Number(sel[0]?.odds) * Number(sel[1]?.odds) * 100) / 100;
    expect(Number(bet?.potentialPayout)).toBeCloseTo(expected, 2);
  });

  it('returns the rejection reason and leaves the balance untouched', async () => {
    const { id } = await createDemoPlayer(db.pool);
    const res = await placeBet(
      db.pool,
      { playerId: id, stake: '5000.00', selections: [pick(m1)] },
      T0,
    );

    expect(res).toMatchObject({ status: 'REJECTED', reasonCode: 'INSUFFICIENT_FUNDS' });
    expect(res.reason).toBeTruthy();
    const view = await getPlayerView(db.pool, id);
    expect(view.available).toBe('1000.00');
    expect(view.activity[0]).toMatchObject({
      status: 'REJECTED',
      reasonCode: 'INSUFFICIENT_FUNDS',
    });
    expect(view.activity[0]?.reason).toBe(res.reason);
  });

  it('rejects malformed input before touching the wallet', async () => {
    const { id } = await createDemoPlayer(db.pool);
    await expect(
      placeBet(db.pool, { playerId: id, stake: 'abc', selections: [pick(m1)] }, T0),
    ).rejects.toBeInstanceOf(PlayerError);
    await expect(
      placeBet(db.pool, { playerId: id, stake: '1.00', selections: [] }, T0),
    ).rejects.toBeInstanceOf(PlayerError);
  });
});

describe('placeBet: server-side offers (C-1)', () => {
  it('prices the bet with the offered odds, not the odds sent by the client', async () => {
    const { id } = await createDemoPlayer(db.pool);
    const offered = pick(m2);
    const res = await placeBet(
      db.pool,
      {
        playerId: id,
        stake: '20.00',
        selections: [{ ...offered, odds: '499.00', isLive: !offered.isLive }],
      },
      T0,
    );
    expect(res.status).toBe('ACCEPTED');
    const bet = (await getPlayerView(db.pool, id)).activity[0];
    expect(Number(bet?.potentialPayout)).toBeCloseTo(
      Math.floor(20 * Number(offered.odds) * 100) / 100,
      2,
    );
    expect(bet?.selections[0]).toMatchObject({ odds: offered.odds, isLive: false });
  });

  it('rejects events or markets that are not offered, including the old per-load matches', async () => {
    const { id } = await createDemoPlayer(db.pool);
    const [old] = generateMatches(123) as [Match];
    const bad = [
      { eventId: 'any-event-i-choose', market: '1X2:HOME' },
      { eventId: m1.eventId, market: '1X2:OVER' },
      { eventId: old.eventId, market: '1X2:HOME' },
    ];
    for (const sel of bad) {
      await expect(
        placeBet(db.pool, { playerId: id, stake: '1.00', selections: [sel] }, T0),
      ).rejects.toMatchObject({ status: 400 });
    }
    expect((await getPlayerView(db.pool, id)).activity).toEqual([]);
  });
});

describe('placeBet: the match clock decides what can be bet', () => {
  it('takes a live bet while the match is live, flagged as live for the risk engine', async () => {
    const { id } = await createDemoPlayer(db.pool);
    const live = await matchAt(m2.eventId, at(2)); // 12:02:30, live since 12:02
    const res = await placeBet(
      db.pool,
      { playerId: id, stake: '5.00', selections: [pick(live, 'DRAW')] },
      at(2),
    );
    expect(res.status).toBe('ACCEPTED');
    const bet = (await getPlayerView(db.pool, id)).activity[0];
    expect(bet?.selections[0]).toMatchObject({ market: 'LIVE:1X2:DRAW', isLive: true });
  });

  it.each([
    ['a pre-match market after kick-off', '1X2:HOME', 2, /ya empezó/],
    ['a live market before kick-off', 'LIVE:1X2:HOME', 0, /todavía no empezó/],
    ['any market after the end', 'LIVE:1X2:HOME', 5, /ya terminó/],
  ] as const)('refuses %s with 409', async (_, market, min, message) => {
    const { id } = await createDemoPlayer(db.pool);
    const sel = { eventId: m2.eventId, market };
    const err = await placeBet(
      db.pool,
      { playerId: id, stake: '1.00', selections: [sel] },
      at(min),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlayerError);
    expect((err as PlayerError).status).toBe(409);
    expect((err as PlayerError).message).toMatch(message);
    expect((await getPlayerView(db.pool, id)).activity).toEqual([]);
  });
});
