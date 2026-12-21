import { describe, expect, it } from 'vitest';
import { parseOdds } from '../money';
import { DEFAULT_RISK_CONFIG, type RiskConfig } from '../risk-config';
import { evaluateLimits, levelFor, nextEwma, nextWindow, scoreRisk } from './engine';
import type { RiskInput } from './types';

const NOW = new Date('2026-12-18T12:00:00Z');
const cfg: RiskConfig = DEFAULT_RISK_CONFIG;

/** A calm, regular player: 20.00 at 2.50, no history pressure. */
function input(overrides: Partial<RiskInput> = {}, player: Partial<RiskInput['player']> = {}) {
  const base: RiskInput = {
    stake: 2_000n,
    potentialPayout: 5_000n,
    liability: 3_000n,
    odds: [parseOdds('2.50')],
    liveSelections: 0,
    totalSelections: 1,
    player: {
      openLiability: 0n,
      windowCount: 0,
      windowStartedAt: null,
      stakeEwma: 2_000n,
      ...player,
    },
    house: { maxEventExposure: 0n, globalExposure: 0n },
    now: NOW,
  };
  return { ...base, ...overrides };
}

describe('scoreRisk — signals', () => {
  it('a calm regular bet is LOW with a near-zero score', () => {
    const r = scoreRisk(input(), cfg);
    expect(r.level).toBe('LOW');
    expect(r.score).toBeLessThan(5);
  });

  it('player exposure = (open + this liability) / player limit', () => {
    const r = scoreRisk(input({}, { openLiability: 1_997_000n }), cfg); // (19_970 + 30) / 20_000
    expect(r.signals.playerExposure.valueBps).toBe(10_000);
    expect(r.signals.playerExposure.points).toBe(25);
  });

  it('velocity counts this request within the window and saturates at the threshold', () => {
    const inWindow = new Date(NOW.getTime() - 10_000);
    expect(
      scoreRisk(input({}, { windowCount: 4, windowStartedAt: inWindow }), cfg).signals.velocity
        .valueBps,
    ).toBe(5_000); // 5 / 10
    expect(
      scoreRisk(input({}, { windowCount: 40, windowStartedAt: inWindow }), cfg).signals.velocity
        .valueBps,
    ).toBe(10_000);
  });

  it('velocity ignores an expired window', () => {
    const old = new Date(NOW.getTime() - 120_000);
    const r = scoreRisk(input({}, { windowCount: 40, windowStartedAt: old }), cfg);
    expect(r.signals.velocity.valueBps).toBe(1_000); // only this request: 1 / 10
  });

  it('stake jump grows with stake / usual stake and saturates at 10x', () => {
    // usual 5.00, now 300.00 -> 60x -> saturated
    const r = scoreRisk(
      input({ stake: 30_000n, potentialPayout: 75_000n, liability: 45_000n }, { stakeEwma: 500n }),
      cfg,
    );
    expect(r.signals.stakeJump.valueBps).toBe(10_000);
    // same as usual -> 0
    expect(scoreRisk(input(), cfg).signals.stakeJump.valueBps).toBe(0);
    // no history -> 0 (nothing to compare with)
    expect(scoreRisk(input({}, { stakeEwma: null }), cfg).signals.stakeJump.valueBps).toBe(0);
  });

  it('live share is the fraction of live selections', () => {
    const r = scoreRisk(input({ liveSelections: 1, totalSelections: 2 }), cfg);
    expect(r.signals.liveShare.valueBps).toBe(5_000);
    expect(r.signals.liveShare.points).toBe(5);
  });

  it('event concentration and house utilisation include this bet', () => {
    const r = scoreRisk(
      input({ house: { maxEventExposure: 12_497_000n, globalExposure: 249_997_000n } }),
      cfg,
    );
    // (124_970 + 30) / 250_000 = 50 %; (2_499_970 + 30) / 5_000_000 = 50 %
    expect(r.signals.eventConcentration.valueBps).toBe(5_000);
    expect(r.signals.houseUtilization.valueBps).toBe(5_000);
  });
});

describe('scoreRisk — score and levels', () => {
  it('the score is the weighted sum of signals, rounded', () => {
    const inWindow = new Date(NOW.getTime() - 5_000);
    const r = scoreRisk(
      input(
        { liveSelections: 1, totalSelections: 1 },
        { openLiability: 1_997_000n, windowCount: 9, windowStartedAt: inWindow },
      ),
      cfg,
    );
    // exposure 25 + velocity 15 + live 10 + payout (50/10000=0.5 %) ~0
    expect(r.score).toBe(50);
    expect(r.level).toBe('HIGH');
  });

  it.each([
    [19, 'LOW'],
    [20, 'MEDIUM'],
    [39, 'MEDIUM'],
    [40, 'HIGH'],
    [59, 'HIGH'],
    [60, 'CRITICAL'],
  ] as const)('score %i is %s', (target, level) => {
    // drive the score through the exposure signal alone (weight 100)
    const only: RiskConfig = {
      ...cfg,
      weights: {
        playerExposure: 100,
        velocity: 0,
        stakeJump: 0,
        payout: 0,
        eventConcentration: 0,
        liveShare: 0,
        houseUtilization: 0,
      },
    };
    const open = BigInt(target) * 20_000n - 3_000n; // (open + 3_000) / 2_000_000 = target %
    const r = scoreRisk(input({}, { openLiability: open }), only);
    expect(r.score).toBe(target);
    expect(r.level).toBe(level);
  });

  it('a burst of big live bets after small ones is CRITICAL (example from the decision)', () => {
    const r = scoreRisk(
      input(
        {
          stake: 30_000n,
          potentialPayout: 90_000n,
          liability: 60_000n,
          odds: [parseOdds('3.00')],
          liveSelections: 1,
        },
        {
          stakeEwma: 500n,
          windowCount: 11,
          windowStartedAt: new Date(NOW.getTime() - 40_000),
          openLiability: 1_500_000n,
        },
      ),
      cfg,
    );
    expect(r.level).toBe('CRITICAL');
  });
});

describe('evaluateLimits — hard limits are independent of the score', () => {
  it('a LOW player is rejected when the stake exceeds the maximum', () => {
    const i = input({ stake: 600_000n, potentialPayout: 1_200_000n, liability: 600_000n });
    const score = { ...scoreRisk(i, cfg), level: 'LOW' as const };
    const r = evaluateLimits(i, score, cfg);
    expect(r.passed).toBe(false);
    expect(r.failed).toMatchObject({
      code: 'STAKE_ABOVE_MAX',
      limit: '5000.00',
      observed: '6000.00',
    });
  });

  it('a HIGH player is accepted when the bet fits the reduced (50 %) limits', () => {
    const i = input({ stake: 200_000n, potentialPayout: 400_000n, liability: 200_000n });
    const r = evaluateLimits(i, { ...scoreRisk(i, cfg), level: 'HIGH' }, cfg);
    expect(r.passed).toBe(true);
    expect(r.factorBps).toBe(5_000);
  });

  it('the same bet is rejected for HIGH but accepted for LOW', () => {
    const i = input({ stake: 300_000n, potentialPayout: 600_000n, liability: 300_000n });
    const s = scoreRisk(i, cfg);
    expect(evaluateLimits(i, { ...s, level: 'LOW' }, cfg).passed).toBe(true);
    const high = evaluateLimits(i, { ...s, level: 'HIGH' }, cfg);
    expect(high.failed).toMatchObject({ code: 'STAKE_ABOVE_MAX', limit: '2500.00' });
  });

  it('a LOW bet from a HIGH player gets the HIGH caps (the stricter level applies)', () => {
    const i = input({ stake: 300_000n, potentialPayout: 600_000n, liability: 300_000n });
    const s = { ...scoreRisk(i, cfg), level: 'LOW' as const };
    expect(evaluateLimits(i, s, cfg, 'LOW').passed).toBe(true);
    const r = evaluateLimits(i, s, cfg, 'HIGH');
    expect(r.failed).toMatchObject({ code: 'STAKE_ABOVE_MAX', limit: '2500.00' });
    expect(r.level).toBe('HIGH');
    expect(r.checks[0]?.observed).toBe('HIGH factor 50.0 % (apuesta LOW, jugador HIGH)');
  });

  it('a calm player does not loosen a risky bet', () => {
    const i = input({ stake: 60_000n, potentialPayout: 120_000n, liability: 60_000n });
    const r = evaluateLimits(i, { ...scoreRisk(i, cfg), level: 'CRITICAL' }, cfg, 'LOW');
    expect(r.level).toBe('CRITICAL');
    expect(r.failed).toMatchObject({ code: 'STAKE_ABOVE_MAX', limit: '500.00' });
  });

  it('CRITICAL is limited to 10 % by default', () => {
    const i = input({ stake: 60_000n, potentialPayout: 120_000n, liability: 60_000n });
    const r = evaluateLimits(i, { ...scoreRisk(i, cfg), level: 'CRITICAL' }, cfg);
    expect(r.failed).toMatchObject({ code: 'STAKE_ABOVE_MAX', limit: '500.00' });
  });

  it('a level factor of 0 blocks the level explicitly', () => {
    const blocked: RiskConfig = {
      ...cfg,
      levelFactorsBps: { ...cfg.levelFactorsBps, CRITICAL: 0 },
    };
    const i = input();
    const r = evaluateLimits(i, { ...scoreRisk(i, blocked), level: 'CRITICAL' }, blocked);
    expect(r.failed?.code).toBe('RISK_LEVEL_BLOCKED');
  });

  it.each([
    ['STAKE_BELOW_MIN', input({ stake: 50n, potentialPayout: 125n, liability: 75n })],
    [
      'PAYOUT_ABOVE_MAX',
      input({
        stake: 10_000n,
        potentialPayout: 6_000_000n,
        liability: 5_990_000n,
        odds: [parseOdds('600')],
      }),
    ],
    ['PLAYER_LIABILITY', input({}, { openLiability: 1_999_000n })],
  ] as const)('reports %s', (code, i) => {
    const r = evaluateLimits(i, { ...scoreRisk(i, cfg), level: 'LOW' }, cfg);
    expect(r.passed).toBe(false);
    expect(r.checks.find((c) => c.code === code)?.passed).toBe(false);
  });

  it('reports ODDS_ABOVE_MAX per selection', () => {
    const i = input({ odds: [parseOdds('2.00'), parseOdds('501')] });
    const r = evaluateLimits(i, { ...scoreRisk(i, cfg), level: 'LOW' }, cfg);
    expect(r.checks.find((c) => c.code === 'ODDS_ABOVE_MAX')).toMatchObject({
      passed: false,
      limit: '500.00',
      observed: '501.00',
    });
  });

  it('a bet with a live selection gets the caps scaled by the live factor (50 % by default)', () => {
    const i = input({
      stake: 300_000n,
      potentialPayout: 600_000n,
      liability: 300_000n,
      liveSelections: 1,
      totalSelections: 2,
    });
    const r = evaluateLimits(i, { ...scoreRisk(i, cfg), level: 'LOW' }, cfg);
    expect(r.failed).toMatchObject({ code: 'STAKE_ABOVE_MAX', limit: '2500.00' });
    expect(r.factorBps).toBe(5_000);
    expect(
      evaluateLimits({ ...i, liveSelections: 0 }, { ...scoreRisk(i, cfg), level: 'LOW' }, cfg)
        .passed,
    ).toBe(true);
  });

  it('the live factor stacks with the level factor', () => {
    const i = input({
      stake: 200_000n,
      potentialPayout: 400_000n,
      liability: 200_000n,
      liveSelections: 1,
    });
    const r = evaluateLimits(i, { ...scoreRisk(i, cfg), level: 'HIGH' }, cfg); // 50 % x 50 %
    expect(r.factorBps).toBe(2_500);
    expect(r.failed).toMatchObject({ code: 'STAKE_ABOVE_MAX', limit: '1250.00' });
  });

  it('a live factor of 0 blocks live bets', () => {
    const noLive: RiskConfig = { ...cfg, liveFactorBps: 0 };
    const i = input({ liveSelections: 1 });
    const r = evaluateLimits(i, { ...scoreRisk(i, noLive), level: 'LOW' }, noLive);
    expect(r.failed?.code).toBe('LIVE_BLOCKED');
  });

  it('lists every check evaluated, for the explanation', () => {
    const i = input();
    const r = evaluateLimits(i, { ...scoreRisk(i, cfg), level: 'LOW' }, cfg);
    expect(r.passed).toBe(true);
    expect(r.checks.map((c) => c.code)).toEqual([
      'RISK_LEVEL_BLOCKED',
      'LIVE_BLOCKED',
      'STAKE_BELOW_MIN',
      'STAKE_ABOVE_MAX',
      'PAYOUT_ABOVE_MAX',
      'ODDS_ABOVE_MAX',
      'PLAYER_LIABILITY',
    ]);
  });
});

describe('evaluateLimits — exact boundaries (at the limit passes, one unit past it fails)', () => {
  /** Same as the default, with room in the player liability so payout cases isolate their check. */
  const roomy: RiskConfig = {
    ...cfg,
    limits: { ...cfg.limits, playerLiability: '100000.00' },
  };
  const odds = (o: string) => [parseOdds(o)];
  const cases: [string, RiskInput, RiskInput, RiskConfig][] = [
    [
      'STAKE_BELOW_MIN',
      input({ stake: 100n, potentialPayout: 250n, liability: 150n }),
      input({ stake: 99n, potentialPayout: 247n, liability: 148n }),
      cfg,
    ],
    [
      'STAKE_ABOVE_MAX',
      input({ stake: 500_000n, potentialPayout: 1_000_000n, liability: 500_000n, odds: odds('2') }),
      input({ stake: 500_001n, potentialPayout: 1_000_002n, liability: 500_001n, odds: odds('2') }),
      cfg,
    ],
    [
      'PAYOUT_ABOVE_MAX',
      input({
        stake: 100_000n,
        potentialPayout: 5_000_000n,
        liability: 4_900_000n,
        odds: odds('50'),
      }),
      input({
        stake: 100_000n,
        potentialPayout: 5_000_001n,
        liability: 4_900_001n,
        odds: odds('50.0001'),
      }),
      roomy,
    ],
    [
      'ODDS_ABOVE_MAX',
      input({ stake: 100n, potentialPayout: 50_000n, liability: 49_900n, odds: odds('500') }),
      input({ stake: 100n, potentialPayout: 50_000n, liability: 49_900n, odds: odds('500.0001') }),
      cfg,
    ],
    [
      'PLAYER_LIABILITY',
      input({}, { openLiability: 1_997_000n }), // + 30.00 = 20000.00 exactly
      input({}, { openLiability: 1_997_001n }),
      cfg,
    ],
  ];

  it.each(cases)('%s', (code, atLimit, past, config) => {
    const ok = evaluateLimits(atLimit, { ...scoreRisk(atLimit, config), level: 'LOW' }, config);
    expect(ok.passed).toBe(true);
    const ko = evaluateLimits(past, { ...scoreRisk(past, config), level: 'LOW' }, config);
    expect(ko.failed?.code).toBe(code);
  });

  it.each([
    ['CRITICAL', 0, 50_000n],
    ['HIGH', 1, 125_000n], // HIGH 50 % x live 50 %
  ] as const)('%s caps scale exactly (factor applied to the cent)', (level, live, cap) => {
    const at = input({
      stake: cap,
      potentialPayout: cap * 2n,
      liability: cap,
      liveSelections: live,
    });
    expect(evaluateLimits(at, { ...scoreRisk(at, cfg), level }, cfg).passed).toBe(true);
    const over = input({
      stake: cap + 1n,
      potentialPayout: (cap + 1n) * 2n,
      liability: cap + 1n,
      liveSelections: live,
    });
    expect(evaluateLimits(over, { ...scoreRisk(over, cfg), level }, cfg).failed?.code).toBe(
      'STAKE_ABOVE_MAX',
    );
  });

  it('a live factor of 0 does not touch pre-match bets', () => {
    const noLive: RiskConfig = { ...cfg, liveFactorBps: 0 };
    const i = input();
    expect(evaluateLimits(i, { ...scoreRisk(i, noLive), level: 'LOW' }, noLive).passed).toBe(true);
  });
});

describe('levelFor — thresholds are inclusive', () => {
  it.each([
    [0, 'LOW'],
    [19, 'LOW'],
    [20, 'MEDIUM'],
    [39, 'MEDIUM'],
    [40, 'HIGH'],
    [59, 'HIGH'],
    [60, 'CRITICAL'],
    [100, 'CRITICAL'],
  ] as const)('score %i -> %s', (score, level) => {
    expect(levelFor(score, cfg)).toBe(level);
  });

  it('every signal saturated scores exactly 100, never more', () => {
    const i = input(
      {
        stake: 500_000n,
        potentialPayout: 5_000_000n,
        liability: 4_500_000n,
        liveSelections: 1,
        house: { maxEventExposure: 25_000_000n, globalExposure: 500_000_000n },
      },
      { openLiability: 2_000_000n, windowCount: 50, windowStartedAt: NOW, stakeEwma: 100n },
    );
    expect(scoreRisk(i, cfg)).toMatchObject({ score: 100, level: 'CRITICAL' });
  });
});

describe('behaviour counters', () => {
  it('nextWindow keeps counting inside the window and restarts after it', () => {
    const start = new Date(NOW.getTime() - 30_000);
    expect(nextWindow(start, 3, NOW, 60)).toEqual({ startedAt: start, count: 4 });
    const old = new Date(NOW.getTime() - 61_000);
    expect(nextWindow(old, 3, NOW, 60)).toEqual({ startedAt: NOW, count: 1 });
    expect(nextWindow(null, 0, NOW, 60)).toEqual({ startedAt: NOW, count: 1 });
  });

  it('nextEwma starts at the first stake and moves 20 % towards each new stake', () => {
    expect(nextEwma(null, 2_000n, 2_000)).toBe(2_000n);
    expect(nextEwma(1_000n, 2_000n, 2_000)).toBe(1_200n);
    expect(nextEwma(1_000n, 500n, 2_000)).toBe(900n);
  });
});
