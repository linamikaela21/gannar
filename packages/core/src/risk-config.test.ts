import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RISK_CONFIG,
  exposureShardsFor,
  isRiskLevel,
  riskConfigSchema,
} from './risk-config';

describe('exposure shards per scope', () => {
  it('defaults to many shards for the global scope only (one row shared by every bet)', () => {
    expect(exposureShardsFor(DEFAULT_RISK_CONFIG, 'event')).toBe(8);
    expect(exposureShardsFor(DEFAULT_RISK_CONFIG, 'market')).toBe(8);
    expect(exposureShardsFor(DEFAULT_RISK_CONFIG, 'global')).toBe(64);
  });

  it('a config without globalExposureShards (older versions) keeps exposureShards for global', () => {
    const old: Record<string, unknown> = { ...DEFAULT_RISK_CONFIG, exposureShards: 8 };
    delete old.globalExposureShards;
    const parsed = riskConfigSchema.parse(old);
    expect(exposureShardsFor(parsed, 'global')).toBe(8);
  });

  it('bounds globalExposureShards to 1..256', () => {
    for (const bad of [0, 257, 1.5]) {
      const cfg = { ...DEFAULT_RISK_CONFIG, globalExposureShards: bad };
      expect(riskConfigSchema.safeParse(cfg).success).toBe(false);
    }
    const ok = { ...DEFAULT_RISK_CONFIG, globalExposureShards: 256 };
    expect(riskConfigSchema.safeParse(ok).success).toBe(true);
  });
});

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

  it('liveFactorBps defaults to 50 % for versions saved before it existed, bounded 0..10000', () => {
    const old: Record<string, unknown> = { ...DEFAULT_RISK_CONFIG };
    delete old.liveFactorBps;
    expect(riskConfigSchema.parse(old).liveFactorBps).toBe(5_000);
    expect(DEFAULT_RISK_CONFIG.liveFactorBps).toBe(5_000);
    for (const bad of [-1, 10_001, 1.5]) {
      expect(
        riskConfigSchema.safeParse({ ...DEFAULT_RISK_CONFIG, liveFactorBps: bad }).success,
      ).toBe(false);
    }
  });

  it('playerLevelDecaySec defaults to one day for older versions, bounded 1 min..30 days', () => {
    const old: Record<string, unknown> = { ...DEFAULT_RISK_CONFIG };
    delete old.playerLevelDecaySec;
    expect(riskConfigSchema.parse(old).playerLevelDecaySec).toBe(86_400);
    expect(DEFAULT_RISK_CONFIG.playerLevelDecaySec).toBe(86_400);
    for (const bad of [59, 2_592_001, 1.5]) {
      expect(
        riskConfigSchema.safeParse({ ...DEFAULT_RISK_CONFIG, playerLevelDecaySec: bad }).success,
      ).toBe(false);
    }
  });
});

describe('isRiskLevel', () => {
  it('accepts only the four levels', () => {
    expect(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].every(isRiskLevel)).toBe(true);
    expect([null, '', 'low', 'BLOCKED', 3].some(isRiskLevel)).toBe(false);
  });
});
