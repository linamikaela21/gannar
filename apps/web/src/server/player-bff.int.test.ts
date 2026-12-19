import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateMatches, type Match } from '@gannar/core';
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

describe('placeBet: server-side offers (C-1)', () => {
  it('prices the bet with the offered odds, not the odds sent by the client', async () => {
    const { id } = await createDemoPlayer(db.pool);
    const offered = pick(m1);
    const res = await placeBet(db.pool, {
      playerId: id,
      stake: '20.00',
      selections: [{ ...offered, odds: '499.00', isLive: !offered.isLive }],
    });
    expect(res.status).toBe('ACCEPTED');
    const bet = (await getPlayerView(db.pool, id)).activity[0];
    expect(Number(bet?.potentialPayout)).toBeCloseTo(
      Math.floor(20 * Number(offered.odds) * 100) / 100,
      2,
    );
    expect(bet?.selections[0]).toMatchObject({ odds: offered.odds, isLive: offered.isLive });
  });

  it('rejects events or markets that are not offered', async () => {
    const { id } = await createDemoPlayer(db.pool);
    const bad = [
      { eventId: 'any-event-i-choose', market: '1X2:HOME', odds: '2.00', isLive: false },
      { eventId: m1.eventId, market: '1X2:OVER', odds: '2.00', isLive: false },
    ];
    for (const sel of bad) {
      await expect(
        placeBet(db.pool, { playerId: id, stake: '1.00', selections: [sel] }),
      ).rejects.toMatchObject({ status: 400 });
    }
    expect((await getPlayerView(db.pool, id)).activity).toEqual([]);
  });
});

const storedOutcome = async (eventId: string) =>
  (
    await db.pool.query<{ outcome: string }>(
      'SELECT outcome FROM demo_event_results WHERE event_id = $1',
      [eventId],
    )
  ).rows[0]?.outcome;

describe('finishBet', () => {
  it('draws and stores the match result once, then settles against it', async () => {
    const [m] = generateMatches(4040) as [Match];
    const a = await createDemoPlayer(db.pool);
    const b = await createDemoPlayer(db.pool);
    const pa = await placeBet(db.pool, { playerId: a.id, stake: '10.00', selections: [pick(m)] });
    const pb = await placeBet(db.pool, {
      playerId: b.id,
      stake: '10.00',
      selections: [pick(m, 'AWAY')],
    });
    expect(await storedOutcome(m.eventId)).toBeUndefined();

    const da = await finishBet(db.pool, { playerId: a.id, reserveId: pa.reserveId });
    const outcome = await storedOutcome(m.eventId);
    const db_ = await finishBet(db.pool, { playerId: b.id, reserveId: pb.reserveId });

    expect(await storedOutcome(m.eventId)).toBe(outcome);
    expect(da.status).toBe(outcome === 'HOME' ? 'SETTLED_WON' : 'SETTLED_LOST');
    expect(db_.status).toBe(outcome === 'AWAY' ? 'SETTLED_WON' : 'SETTLED_LOST');

    const view = await getPlayerView(db.pool, a.id);
    const bet = view.activity[0];
    expect(bet?.status).toBe(da.status);
    if (da.status === 'SETTLED_WON') {
      expect(bet?.payout).toBe(bet?.potentialPayout);
      expect(Number(view.available)).toBeCloseTo(990 + Number(bet?.potentialPayout), 2);
    } else {
      expect(view.available).toBe('990.00');
    }

    // Finishing twice is harmless (idempotent settle, money moves once).
    await finishBet(db.pool, { playerId: a.id, reserveId: pa.reserveId });
    expect((await getPlayerView(db.pool, a.id)).available).toBe(view.available);
    expect((await verifyLedger(db.pool)).violations).toEqual([]);
  });

  it('refuses new bets on a match that already finished', async () => {
    const [m] = generateMatches(5050) as [Match];
    const { id } = await createDemoPlayer(db.pool);
    const placed = await placeBet(db.pool, { playerId: id, stake: '1.00', selections: [pick(m)] });
    await finishBet(db.pool, { playerId: id, reserveId: placed.reserveId });

    await expect(
      placeBet(db.pool, { playerId: id, stake: '1.00', selections: [pick(m)] }),
    ).rejects.toMatchObject({ status: 409 });
  });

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
