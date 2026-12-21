import { z } from 'zod';
import { isMoney, isOdds } from './money';

/**
 * Risk configuration (editable by operators, versioned in the DB).
 * Money as decimal strings, ratios as integer basis points (10_000 = 100 %) — no floats.
 * Default values are reasoned assumptions for this exercise, NOT real bookmaker rules.
 */
const money = z.string().refine(isMoney, 'invalid money');
const bps = z.number().int().min(0).max(10_000);
const weight = z.number().int().min(0).max(100);

export const RISK_LEVELS = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const isRiskLevel = (v: unknown): v is RiskLevel =>
  typeof v === 'string' && (RISK_LEVELS as readonly string[]).includes(v);

export const riskConfigSchema = z
  .strictObject({
    limits: z.strictObject({
      minStake: money,
      maxStake: money,
      maxPayout: money,
      maxOdds: z.string().refine(isOdds, 'invalid odds'),
      playerLiability: money,
      eventLiability: money,
      marketLiability: money,
      globalLiability: money,
    }),
    /** Multiplier applied to stake / payout / player-liability caps per level. 0 = reject. */
    levelFactorsBps: z.strictObject({ LOW: bps, MEDIUM: bps, HIGH: bps, CRITICAL: bps }),
    /**
     * Extra multiplier on the same caps when any selection is live (in-play bets are riskier:
     * the price moves while the bet is placed). 0 = no live bets. Defaults to 50 % for
     * versions saved before it existed.
     */
    liveFactorBps: bps.default(5_000),
    /**
     * Seconds without a request at the player's level before that level drops one step (the
     * player level rises at once). Defaults to one day for versions saved before it existed.
     */
    playerLevelDecaySec: z.number().int().min(60).max(2_592_000).default(86_400),
    /** Score thresholds: score >= medium -> MEDIUM, >= high -> HIGH, >= critical -> CRITICAL. */
    levelThresholds: z.strictObject({
      medium: z.number().int().min(1).max(100),
      high: z.number().int().min(1).max(100),
      critical: z.number().int().min(1).max(100),
    }),
    weights: z.strictObject({
      playerExposure: weight,
      velocity: weight,
      stakeJump: weight,
      payout: weight,
      eventConcentration: weight,
      liveShare: weight,
      houseUtilization: weight,
    }),
    signals: z.strictObject({
      velocityWindowSec: z.number().int().min(5).max(3600),
      /** Bets per window considered "full" velocity signal. */
      velocityThreshold: z.number().int().min(1).max(10_000),
      /** stake / EWMA ratio at which the stake-jump signal saturates (x100: 1000 = 10x). */
      stakeJumpSaturationPct: z.number().int().min(101).max(100_000),
      /** EWMA smoothing factor in bps (2000 = 0.2). */
      ewmaAlphaBps: bps,
      /** Potential payout that saturates the payout signal. */
      payoutReference: money,
    }),
    reservationTtlSec: z.number().int().min(30).max(86_400),
    /** Shards per event / market scope (and per global scope when the next field is absent). */
    exposureShards: z.number().int().min(1).max(64),
    /**
     * Shards of the global scope, which every bet touches. Optional: versions written before
     * it existed keep `exposureShards` for global. Fixed for the life of a database.
     */
    globalExposureShards: z.number().int().min(1).max(256).optional(),
  })
  .refine(
    (c) =>
      c.levelThresholds.medium < c.levelThresholds.high &&
      c.levelThresholds.high < c.levelThresholds.critical,
    {
      error: 'thresholds must be increasing (medium < high < critical)',
      path: ['levelThresholds'],
    },
  )
  .refine((c) => Object.values(c.weights).reduce((a, b) => a + b, 0) === 100, {
    error: 'weights must add up to 100',
    path: ['weights'],
  });

export type RiskConfig = z.infer<typeof riskConfigSchema>;

export const DEFAULT_RISK_CONFIG: RiskConfig = {
  limits: {
    minStake: '1.00',
    maxStake: '5000.00',
    maxPayout: '50000.00',
    maxOdds: '500.00',
    playerLiability: '20000.00',
    eventLiability: '250000.00',
    marketLiability: '100000.00',
    globalLiability: '5000000.00',
  },
  levelFactorsBps: { LOW: 10_000, MEDIUM: 10_000, HIGH: 5_000, CRITICAL: 1_000 },
  liveFactorBps: 5_000,
  playerLevelDecaySec: 86_400,
  levelThresholds: { medium: 20, high: 40, critical: 60 },
  weights: {
    playerExposure: 25,
    velocity: 15,
    stakeJump: 15,
    payout: 15,
    eventConcentration: 10,
    liveShare: 10,
    houseUtilization: 10,
  },
  signals: {
    velocityWindowSec: 60,
    velocityThreshold: 10,
    stakeJumpSaturationPct: 1000,
    ewmaAlphaBps: 2000,
    payoutReference: '10000.00',
  },
  reservationTtlSec: 600,
  exposureShards: 8,
  globalExposureShards: 64,
};

/** Number of exposure shards of a scope under this configuration. */
export function exposureShardsFor(
  config: Pick<RiskConfig, 'exposureShards' | 'globalExposureShards'>,
  scope: 'event' | 'market' | 'global',
): number {
  return scope === 'global'
    ? (config.globalExposureShards ?? config.exposureShards)
    : config.exposureShards;
}
