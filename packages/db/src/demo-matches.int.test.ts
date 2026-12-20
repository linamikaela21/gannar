import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type DemoSchedule,
  findMatch,
  generateMatches,
  type MatchOutcome,
  resolveDemoOffer,
  type Selection,
} from '@gannar/core';
import { createTestDb, type TestDb } from './testing';
import { createPlayer, getBalance } from './players';
import { reserve } from './usecases/reserve';
import { debit } from './usecases/debit';
import { processSettlement, settle } from './usecases/settle';
import { verifyLedger } from './usecases/verify';
import { ensureDemoSchedule, listDemoMatches, settleDemoMatches } from './demo-matches';
import { runWorkerTick } from './jobs';

const S: DemoSchedule = { slotSec: 60, leadSec: 300, liveSec: 180 };
// 12:00:30 → matches kick off at 12:01 … 12:05 and end 3 min later.
const T0 = new Date('2026-12-19T12:00:30Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb(20);
});
afterAll(async () => {
  await db.close();
});

let seq = 0;
/** A debited demo bet (reserve id `web-…`, as the player BFF creates them). */
async function demoBet(
  selections: Selection[],
  stake = '10.00',
): Promise<{ p: string; r: string }> {
  const n = String(++seq);
  const p = `DP-${n}`;
  const r = `web-${n}`;
  await createPlayer(db.pool, { id: p, currency: 'USD', initialBalance: 100_000n });
  const odds = selections.reduce((a, s) => a * Number(s.odds), 1);
  const res = await reserve(db.pool, {
    reserveId: r,
    playerId: p,
    currency: 'USD',
    stake,
    potentialPayout: (Math.floor(Number(stake) * odds * 100) / 100).toFixed(2),
    selections,
  });
  expect(res.body.status).toBe('ACCEPTED');
  expect((await debit(db.pool, { reserveId: r, playerId: p, amount: stake })).httpStatus).toBe(200);
  return { p, r };
}

async function offer(eventId: string, market: string, now: Date): Promise<Selection> {
  const m = (await listDemoMatches(db.pool, now, 3600)).find((x) => x.eventId === eventId);
  if (!m) throw new Error(`no match ${eventId}`);
  const r = resolveDemoOffer(m, market, now);
  if (!r.ok) throw new Error(r.reason);
  return r.offer;
}

async function betStatus(r: string): Promise<string | undefined> {
  const { rows } = await db.pool.query<{ status: string }>(
    'SELECT status FROM bets WHERE reserve_id = $1',
    [r],
  );
  return rows[0]?.status;
}

async function payAll(): Promise<void> {
  const { rows } = await db.pool.query<{ reserve_id: string }>(
    `SELECT reserve_id FROM settlement_inbox WHERE status = 'PENDING'`,
  );
  for (const row of rows) await processSettlement(db.pool, row.reserve_id);
}

const always = (o: MatchOutcome) => (): MatchOutcome => o;

describe('demo match schedule', () => {
  it('opens the matches that kick off within the lead time, once, whoever asks', async () => {
    await Promise.all(Array.from({ length: 5 }, () => ensureDemoSchedule(db.pool, T0, S)));
    const list = await listDemoMatches(db.pool, T0, 120);
    expect(list.map((m) => m.startsAt.toISOString())).toEqual([
      '2026-12-19T12:01:00.000Z',
      '2026-12-19T12:02:00.000Z',
      '2026-12-19T12:03:00.000Z',
      '2026-12-19T12:04:00.000Z',
      '2026-12-19T12:05:00.000Z',
    ]);
    expect(list[0]?.outcome).toBeNull();
    expect(list[0]?.liveMarkets).toHaveLength(3);
  });

  it('lists recently finished matches with their result and hides older ones', async () => {
    await settleDemoMatches(db.pool, at(4.5), { draw: always('DRAW') }); // 12:01 match ended 12:04
    const recent = await listDemoMatches(db.pool, at(4.5), 120);
    expect(recent[0]).toMatchObject({ outcome: 'DRAW' });
    const later = await listDemoMatches(db.pool, at(10), 60);
    expect(later.some((m) => m.startsAt.toISOString() === '2026-12-19T12:01:00.000Z')).toBe(false);
  });
});

describe('automatic settlement when a match ends', () => {
  it('settles every open bet of the match once, with the drawn result', async () => {
    await ensureDemoSchedule(db.pool, at(1), S); // adds 12:06
    const id = 'm-' + String(Date.parse('2026-12-19T12:06:00Z') / 60_000);
    const winner = await demoBet([await offer(id, '1X2:HOME', at(1))]);
    const loser = await demoBet([await offer(id, '1X2:AWAY', at(1))]);
    const live = await demoBet([await offer(id, 'LIVE:1X2:HOME', at(6.5))]);

    // Still live at 12:08: nothing to settle yet.
    expect((await settleDemoMatches(db.pool, at(7.5), { draw: always('HOME') })).settled).toBe(0);
    expect(await betStatus(winner.r)).toBe('DEBITED');

    const draws: string[] = [];
    const first = await settleDemoMatches(db.pool, at(9), {
      draw: () => {
        draws.push(id);
        return 'HOME';
      },
    });
    expect(first.settled).toBe(3);
    // Later runs (other instances, the cron) change nothing: drawn once, settled once.
    await Promise.all(
      Array.from({ length: 4 }, () => settleDemoMatches(db.pool, at(9), { draw: always('AWAY') })),
    );
    await payAll();
    expect(draws).toEqual([id]);
    expect(await betStatus(winner.r)).toBe('SETTLED_WON');
    expect(await betStatus(live.r)).toBe('SETTLED_WON');
    expect(await betStatus(loser.r)).toBe('SETTLED_LOST');
    const { rows } = await db.pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM ledger_entries WHERE kind = 'PAYOUT' AND reserve_id = ANY($1)`,
      [[winner.r, live.r, loser.r]],
    );
    expect(rows[0]?.n).toBe('2');
    expect((await getBalance(db.pool, loser.p)).available).toBe(99_000n);
  });

  it('a combo waits until all its matches have ended', async () => {
    await ensureDemoSchedule(db.pool, at(3), S); // 12:04 … 12:08
    const a = 'm-' + String(Date.parse('2026-12-19T12:07:00Z') / 60_000);
    const b = 'm-' + String(Date.parse('2026-12-19T12:08:00Z') / 60_000);
    const combo = await demoBet([
      await offer(a, '1X2:DRAW', at(3)),
      await offer(b, '1X2:DRAW', at(3)),
    ]);

    await settleDemoMatches(db.pool, at(10), { draw: always('DRAW') }); // a ended, b live
    expect(await betStatus(combo.r)).toBe('DEBITED');
    await settleDemoMatches(db.pool, at(11.5), { draw: always('DRAW') });
    await payAll();
    expect(await betStatus(combo.r)).toBe('SETTLED_WON');
  });

  it('settles bets left open on the old per-load matches (ev-…) against their stored result', async () => {
    const [m] = generateMatches(4242);
    if (!m) throw new Error('fixture');
    const k = m.markets.find((x) => x.outcome === 'AWAY');
    if (!k || !findMatch(m.eventId)) throw new Error('fixture');
    const legacy = await demoBet([
      { eventId: m.eventId, market: k.market, odds: k.odds, isLive: m.isLive },
    ]);
    await db.pool.query(`INSERT INTO demo_event_results (event_id, outcome) VALUES ($1, 'AWAY')`, [
      m.eventId,
    ]);
    await settleDemoMatches(db.pool, at(12), {});
    await payAll();
    expect(await betStatus(legacy.r)).toBe('SETTLED_WON');
  });

  it('never touches provider bets', async () => {
    const r = 'PROV-1';
    await createPlayer(db.pool, { id: 'PP-1', currency: 'USD', initialBalance: 10_000n });
    await reserve(db.pool, {
      reserveId: r,
      playerId: 'PP-1',
      currency: 'USD',
      stake: '10.00',
      potentialPayout: '20.00',
      selections: [{ eventId: 'ev-4242-0', market: '1X2:HOME', odds: '2.00', isLive: false }],
    });
    await debit(db.pool, { reserveId: r, playerId: 'PP-1', amount: '10.00' });
    await settleDemoMatches(db.pool, at(12), {});
    expect(await betStatus(r)).toBe('DEBITED');
  });

  it('the worker tick (permanent worker and production cron) settles and pays ended matches', async () => {
    // A real-clock match: kicked off 10 min ago, so it ended 7 min ago.
    const now = new Date();
    const slot = Math.floor((now.getTime() - 10 * 60_000) / 60_000);
    await ensureDemoSchedule(db.pool, new Date((slot - 1) * 60_000), S);
    const id = `m-${String(slot)}`;
    const bet = await demoBet([await offer(id, '1X2:HOME', new Date((slot - 1) * 60_000))]);

    const r = await runWorkerTick(db.pool, { owner: 't', batch: 50, leaseSec: 30, concurrency: 4 });
    expect(r.done).toBeGreaterThanOrEqual(1);
    expect(await betStatus(bet.r)).toMatch(/^SETTLED_/);
  });

  it('a failing demo settlement never blocks provider settlements in the same tick', async () => {
    await createPlayer(db.pool, { id: 'PP-2', currency: 'USD', initialBalance: 10_000n });
    await reserve(db.pool, {
      reserveId: 'PROV-2',
      playerId: 'PP-2',
      currency: 'USD',
      stake: '10.00',
      potentialPayout: '20.00',
      selections: [{ eventId: 'E-9', market: 'M', odds: '2.00', isLive: false }],
    });
    await debit(db.pool, { reserveId: 'PROV-2', playerId: 'PP-2', amount: '10.00' });
    await settle(db.pool, { reserveId: 'PROV-2', playerId: 'PP-2', result: 'LOST' });
    // e.g. production code deployed before its migration ran
    await db.pool.query('ALTER TABLE demo_matches RENAME TO demo_matches_gone');
    try {
      const r = await runWorkerTick(db.pool, {
        owner: 't2',
        batch: 50,
        leaseSec: 30,
        concurrency: 4,
      });
      expect(r.errors).toBe(1);
      expect(await betStatus('PROV-2')).toBe('SETTLED_LOST');
    } finally {
      await db.pool.query('ALTER TABLE demo_matches_gone RENAME TO demo_matches');
    }
  });

  it('keeps the ledger consistent', async () => {
    expect((await verifyLedger(db.pool)).ok).toBe(true);
  });
});
