import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_RISK_CONFIG, type ReserveRequest } from '@gannar/core';
import { createTestDb, type TestDb } from '../testing';
import { createPlayer } from '../players';
import { publishRiskConfig } from '../config';
import { getDecision } from '../decisions';
import { reserve } from './reserve';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb(20);
  await createPlayer(db.pool, { id: 'P-1', currency: 'USD', initialBalance: 1_000_000n });
});
afterAll(async () => {
  await db.close();
});

let n = 0;
function bet(stake = '20.00', odds = '2.50'): ReserveRequest {
  return {
    reserveId: `R-${String(++n)}`,
    playerId: 'P-1',
    currency: 'USD',
    stake,
    potentialPayout: (Number(stake) * Number(odds)).toFixed(2),
    selections: [{ eventId: 'E-1', market: 'Ganador', odds, isLive: true }],
  };
}

function decisionId(body: Record<string, unknown>): number {
  const id = body.decisionId;
  if (typeof id !== 'number') throw new Error(`no decisionId in ${JSON.stringify(body)}`);
  return id;
}

describe('explainable decisions', () => {
  it('stores score, level, every signal, every limit, exposure and timings of an acceptance', async () => {
    const res = await reserve(db.pool, bet());
    expect(res.body.status).toBe('ACCEPTED');
    const d = await getDecision(db.pool, decisionId(res.body));
    expect(d).toMatchObject({
      reserveId: res.body.reserveId,
      playerId: 'P-1',
      outcome: 'ACCEPTED',
      reasonCode: null,
      level: 'LOW',
      configVersion: 1,
    });
    expect(Object.keys(d?.signals ?? {})).toHaveLength(7);
    expect(d?.signals.liveShare).toMatchObject({ valueBps: 10_000, weight: 10 });
    expect(d?.limits.map((l) => l.code)).toEqual([
      'RISK_LEVEL_BLOCKED',
      'LIVE_BLOCKED',
      'STAKE_BELOW_MIN',
      'STAKE_ABOVE_MAX',
      'PAYOUT_ABOVE_MAX',
      'ODDS_ABOVE_MAX',
      'PLAYER_LIABILITY',
      'EVENT_LIABILITY',
      'MARKET_LIABILITY',
      'GLOBAL_LIABILITY',
    ]);
    expect(d?.exposure).toMatchObject({ liability: '30.00' });
    expect(Object.keys(d?.timings ?? {})).toEqual(
      expect.arrayContaining(['lockMs', 'configMs', 'scoreMs', 'exposureMs', 'writeMs']),
    );
    expect(d?.latencyMs).toBeGreaterThan(0);
  });

  it('explains a hard-limit rejection with the observed value and the effective limit', async () => {
    const res = await reserve(db.pool, bet('6000.00', '2.00'));
    const d = await getDecision(db.pool, decisionId(res.body));
    expect(d).toMatchObject({ outcome: 'REJECTED', reasonCode: 'STAKE_ABOVE_MAX' });
    // The effective cap depends on the level recorded in the decision and, since this bet is
    // live, on the live factor too (level factor x live factor x 5000.00).
    const level = DEFAULT_RISK_CONFIG.levelFactorsBps[d?.level ?? 'LOW'];
    const factor = Math.floor((level * DEFAULT_RISK_CONFIG.liveFactorBps) / 10_000);
    expect(d?.limits.find((l) => l.code === 'STAKE_ABOVE_MAX')).toMatchObject({
      passed: false,
      limit: ((5000 * factor) / 10_000).toFixed(2),
      observed: '6000.00',
    });
    expect(d?.reason).toMatch(/6000\.00/);
  });

  it('can be explained with the rules of its own version after the rules change', async () => {
    const before = await reserve(db.pool, bet());
    const cfg = structuredClone(DEFAULT_RISK_CONFIG);
    cfg.limits.maxStake = '1.50';
    await publishRiskConfig(db.pool, { config: cfg, changedBy: 'op', reason: 'test' });

    const d = await getDecision(db.pool, decisionId(before.body));
    expect(d?.configVersion).toBe(1);
    expect(d?.config.limits.maxStake).toBe('5000.00'); // rules in force at decision time
  });

  it('a retried reserve does not create a second decision', async () => {
    const r = bet();
    const first = await reserve(db.pool, r);
    const again = await reserve(db.pool, r);
    expect(again.body.decisionId).toBe(first.body.decisionId);
    const { rows } = await db.pool.query('SELECT 1 FROM risk_decisions WHERE reserve_id = $1', [
      r.reserveId,
    ]);
    expect(rows).toHaveLength(1);
  });
});
