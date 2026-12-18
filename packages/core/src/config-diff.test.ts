import { describe, expect, it } from 'vitest';
import { diffConfig } from './config-diff';
import { DEFAULT_RISK_CONFIG } from './risk-config';

describe('diffConfig', () => {
  it('is empty for identical configs', () => {
    expect(diffConfig(DEFAULT_RISK_CONFIG, structuredClone(DEFAULT_RISK_CONFIG))).toEqual([]);
  });

  it('lists every changed leaf with its dotted path', () => {
    const next = structuredClone(DEFAULT_RISK_CONFIG);
    next.limits.maxStake = '1000.00';
    next.levelFactorsBps.CRITICAL = 0;
    expect(diffConfig(DEFAULT_RISK_CONFIG, next)).toEqual([
      { path: 'levelFactorsBps.CRITICAL', from: 1000, to: 0 },
      { path: 'limits.maxStake', from: '5000.00', to: '1000.00' },
    ]);
  });

  it('reports added and removed keys', () => {
    expect(diffConfig({ a: 1 }, { b: 2 })).toEqual([
      { path: 'a', from: 1, to: undefined },
      { path: 'b', from: undefined, to: 2 },
    ]);
  });
});
