import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { betResult, generateMatches, matchResult, OUTCOMES, type Match } from '@gannar/core';
import { verifyLedger } from '@gannar/db';
import { createTestDb, type TestDb } from '@gannar/db/testing';
import {
  createDemoPlayer,
  finishBet,
  getPlayerView,
  listPlayers,
  placeBet,
  PlayerError,
} from './player-bff';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb(10);
});
afterAll(async () => {
  await db.close();
});

const [m1, m2] = generateMatches(123) as [Match, Match];
const pick = (m: Match, outcome = m.markets[0]?.outcome ?? 'HOME') => {
  const k = m.markets.find((x) => x.outcome === outcome);
  if (!k) throw new Error('market');
  return { eventId: m.eventId, market: k.market, odds: k.odds, isLive: m.isLive };
};

describe('demo players', () => {
  it('creates a player with the demo balance and lists it', async () => {
    const { id } = await createDemoPlayer(db.pool, 'Ana');
    const players = await listPlayers(db.pool);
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

describe('placeBet', () => {
  it('reserves and debits an accepted bet through the provider use cases', async () => {
    const { id } = await createDemoPlayer(db.pool);
    const sel = [pick(m1), pick(m2)];
    const res = await placeBet(db.pool, { playerId: id, stake: '10.00', selections: sel });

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
    const res = await placeBet(db.pool, { playerId: id, stake: '5000.00', selections: [pick(m1)] });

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
      placeBet(db.pool, { playerId: id, stake: 'abc', selections: [pick(m1)] }),
    ).rejects.toBeInstanceOf(PlayerError);
    await expect(
      placeBet(db.pool, { playerId: id, stake: '1.00', selections: [] }),
    ).rejects.toBeInstanceOf(PlayerError);
  });
});

describe('finishBet', () => {
  it.each(['WON', 'LOST'] as const)(
    'settles a %s bet with the fixed match result',
    async (want) => {
      const { id } = await createDemoPlayer(db.pool);
      const right = matchResult(m1.eventId);
      const outcome = want === 'WON' ? right : (OUTCOMES.find((o) => o !== right) ?? 'HOME');
      const sel = [pick(m1, outcome)];
      expect(betResult(sel)).toBe(want);
      const placed = await placeBet(db.pool, { playerId: id, stake: '10.00', selections: sel });

      const done = await finishBet(db.pool, { playerId: id, reserveId: placed.reserveId });

      const view = await getPlayerView(db.pool, id);
      const bet = view.activity[0];
      expect(done.status).toBe(`SETTLED_${want}`);
      expect(bet?.status).toBe(`SETTLED_${want}`);
      if (want === 'WON') {
        expect(bet?.payout).toBe(bet?.potentialPayout);
        expect(Number(view.available)).toBeCloseTo(990 + Number(bet?.potentialPayout), 2);
      } else {
        expect(view.available).toBe('990.00');
      }

      // Finishing twice is harmless (idempotent settle, money moves once).
      await finishBet(db.pool, { playerId: id, reserveId: placed.reserveId });
      expect((await getPlayerView(db.pool, id)).available).toBe(view.available);
      expect((await verifyLedger(db.pool)).violations).toEqual([]);
    },
  );

  it("refuses another player's bet or a bet that is not open", async () => {
    const a = await createDemoPlayer(db.pool);
    const b = await createDemoPlayer(db.pool);
    const placed = await placeBet(db.pool, {
      playerId: a.id,
      stake: '1.00',
      selections: [pick(m1)],
    });
    await expect(
      finishBet(db.pool, { playerId: b.id, reserveId: placed.reserveId }),
    ).rejects.toBeInstanceOf(PlayerError);
    const rejected = await placeBet(db.pool, {
      playerId: a.id,
      stake: '99999.00',
      selections: [pick(m1)],
    });
    await expect(
      finishBet(db.pool, { playerId: a.id, reserveId: rejected.reserveId }),
    ).rejects.toBeInstanceOf(PlayerError);
  });
});
