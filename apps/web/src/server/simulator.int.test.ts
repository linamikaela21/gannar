import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DemoSchedule, SimProfile } from '@gannar/core';
import { ensureDemoSchedule, runWorkerTick, settleDemoMatches, verifyLedger } from '@gannar/db';
import { createTestDb, type TestDb } from '@gannar/db/testing';
import { getPlayerView } from './player-bff';
import { runSimulatorStep, SimulatorError } from './simulator';

const schedule: DemoSchedule = { slotSec: 60, leadSec: 300, liveSec: 180 };
// 12:02:30 → the 12:01 and 12:02 matches are live, 12:03 … 12:07 are upcoming.
const now = new Date('2030-01-01T12:02:30Z');
const step = (input: { profile: SimProfile; seed: number; playerId?: string }) =>
  runSimulatorStep(db.pool, { ...input, now, schedule });

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb(10);
  // Matches are created while upcoming: open the schedule a couple of minutes earlier.
  await ensureDemoSchedule(db.pool, new Date('2030-01-01T12:00:30Z'), schedule);
});
afterAll(async () => {
  await db.close();
});

describe('runSimulatorStep', () => {
  it('creates a player for the profile and places its bets through the real use cases', async () => {
    const s = await step({ profile: 'casual', seed: 5 });
    expect(s.playerId).toMatch(/^demo-/);
    expect(s.placed).toBeGreaterThan(0);
    expect(s.accepted + s.rejected).toBe(s.placed);

    const view = await getPlayerView(db.pool, s.playerId);
    expect(view.displayName).toBe('Simulador · casual');
    expect(view.activity).toHaveLength(s.placed);
    expect(view.available).toBe(s.available);
    // Only matches open at this time: scheduled ids, pre-match or live markets as offered.
    for (const b of view.activity) {
      for (const sel of b.selections) expect(sel.eventId).toMatch(/^m-\d+$/);
    }
  });

  it('keeps betting with the same player on later ticks', async () => {
    const first = await step({ profile: 'burst', seed: 1 });
    const second = await step({
      profile: 'burst',
      seed: 2,
      playerId: first.playerId,
    });
    expect(second.playerId).toBe(first.playerId);
    const view = await getPlayerView(db.pool, first.playerId, 100);
    expect(view.activity).toHaveLength(first.placed + second.placed);
  });

  it('counts rejections by reason (high-roller runs out of balance)', async () => {
    const a = await step({ profile: 'high-roller', seed: 9 });
    let rejected = a.rejected;
    const reasons = { ...a.reasons };
    for (let seed = 10; seed < 14; seed++) {
      const s = await step({
        profile: 'high-roller',
        seed,
        playerId: a.playerId,
      });
      rejected += s.rejected;
      for (const [k, v] of Object.entries(s.reasons)) reasons[k] = (reasons[k] ?? 0) + v;
    }
    expect(rejected).toBeGreaterThan(0);
    expect(reasons.INSUFFICIENT_FUNDS).toBeGreaterThan(0);
  });

  it('live: bets on the live matches, flagged live for the risk engine', async () => {
    const s = await step({ profile: 'live', seed: 3 });
    const view = await getPlayerView(db.pool, s.playerId);
    expect(view.activity.length).toBeGreaterThan(0);
    for (const b of view.activity) expect(b.selections.every((x) => x.isLive)).toBe(true);
  });

  it("its bets are settled when their matches end, like everybody else's", async () => {
    const s = await step({ profile: 'casual', seed: 21 });
    await settleDemoMatches(db.pool, new Date('2030-01-01T12:20:00Z'));
    await runWorkerTick(db.pool, { owner: 'sim', batch: 500, leaseSec: 30, concurrency: 4 });
    const view = await getPlayerView(db.pool, s.playerId);
    expect(view.activity.every((b) => b.status !== 'DEBITED')).toBe(true);
    expect(view.reserved).toBe('0.00');
  });

  it('leaves the ledger consistent', async () => {
    const report = await verifyLedger(db.pool);
    expect(report.violations).toEqual([]);
  });

  it('refuses unknown profiles and players', async () => {
    await expect(step({ profile: 'nope' as never, seed: 1 })).rejects.toBeInstanceOf(
      SimulatorError,
    );
    await expect(
      step({ profile: 'casual', seed: 1, playerId: 'demo-missing' }),
    ).rejects.toBeInstanceOf(SimulatorError);
  });
});
