import { describe, expect, it } from 'vitest';
import { DEFAULT_RISK_CONFIG, riskConfigSchema } from './risk-config';

describe('riskConfigSchema', () => {
  it('accepts the default configuration', () => {
    expect(riskConfigSchema.safeParse(DEFAULT_RISK_CONFIG).success).toBe(true);
  });

  it('rejects weights that do not add up to 100', () => {
    const cfg = {
      ...DEFAULT_RISK_CONFIG,
      weights: { ...DEFAULT_RISK_CONFIG.weights, velocity: 50 },
    };
    expect(riskConfigSchema.safeParse(cfg).success).toBe(false);
  });

  it('rejects non-increasing level thresholds', () => {
    const cfg = { ...DEFAULT_RISK_CONFIG, levelThresholds: { medium: 50, high: 50, critical: 75 } };
    expect(riskConfigSchema.safeParse(cfg).success).toBe(false);
  });

  it('rejects float money and factors', () => {
    const cfg = {
      ...DEFAULT_RISK_CONFIG,
      limits: { ...DEFAULT_RISK_CONFIG.limits, maxStake: 5000 },
    };
    expect(riskConfigSchema.safeParse(cfg).success).toBe(false);
    const cfg2 = {
      ...DEFAULT_RISK_CONFIG,
      levelFactorsBps: { ...DEFAULT_RISK_CONFIG.levelFactorsBps, HIGH: 0.5 },
    };
    expect(riskConfigSchema.safeParse(cfg2).success).toBe(false);
  });
});
