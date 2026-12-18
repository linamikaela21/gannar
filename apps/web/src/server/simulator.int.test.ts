import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyLedger } from '@gannar/db';
import { createTestDb, type TestDb } from '@gannar/db/testing';
import { getPlayerView } from './player-bff';
import { runSimulatorStep, SimulatorError } from './simulator';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb(10);
});
afterAll(async () => {
  await db.close();
});

describe('runSimulatorStep', () => {
  it('creates a player for the profile and places its bets through the real use cases', async () => {
    const step = await runSimulatorStep(db.pool, { profile: 'casual', seed: 5 });
    expect(step.playerId).toMatch(/^demo-/);
    expect(step.placed).toBeGreaterThan(0);
    expect(step.accepted + step.rejected).toBe(step.placed);

    const view = await getPlayerView(db.pool, step.playerId);
    expect(view.displayName).toBe('Simulador · casual');
    expect(view.activity).toHaveLength(step.placed);
    expect(view.available).toBe(step.available);
  });

  it('keeps betting with the same player on later ticks', async () => {
    const first = await runSimulatorStep(db.pool, { profile: 'burst', seed: 1 });
    const second = await runSimulatorStep(db.pool, {
      profile: 'burst',
      seed: 2,
      playerId: first.playerId,
    });
    expect(second.playerId).toBe(first.playerId);
    const view = await getPlayerView(db.pool, first.playerId, 100);
    expect(view.activity).toHaveLength(first.placed + second.placed);
  });

  it('counts rejections by reason (high-roller runs out of balance)', async () => {
    const a = await runSimulatorStep(db.pool, { profile: 'high-roller', seed: 9 });
    let rejected = a.rejected;
    const reasons = { ...a.reasons };
    for (let seed = 10; seed < 14; seed++) {
      const s = await runSimulatorStep(db.pool, {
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

  it('settles every open bet of the player when asked (mass settlement)', async () => {
    const step = await runSimulatorStep(db.pool, { profile: 'live', seed: 3, settle: true });
    expect(step.settled).toBe(step.accepted);
    const view = await getPlayerView(db.pool, step.playerId);
    expect(view.activity.every((b) => b.status !== 'DEBITED')).toBe(true);
    expect(view.reserved).toBe('0.00');
  });

  it('leaves the ledger consistent', async () => {
    const report = await verifyLedger(db.pool);
    expect(report.violations).toEqual([]);
  });

  it('refuses unknown profiles and players', async () => {
    await expect(
      runSimulatorStep(db.pool, { profile: 'nope' as never, seed: 1 }),
    ).rejects.toBeInstanceOf(SimulatorError);
    await expect(
      runSimulatorStep(db.pool, { profile: 'casual', seed: 1, playerId: 'demo-missing' }),
    ).rejects.toBeInstanceOf(SimulatorError);
  });
});
