import type { Cents } from '../money';
import type { RiskLevel } from '../risk-config';

/** Everything the engine needs about one reserve request. All money in cents. */
export interface RiskInput {
  stake: Cents;
  potentialPayout: Cents;
  /** potentialPayout - stake: what the house can lose on this bet. */
  liability: Cents;
  /** Odds per selection, fixed point x10_000. */
  odds: readonly bigint[];
  liveSelections: number;
  totalSelections: number;
  player: {
    openLiability: Cents;
    /** Requests already seen in the current velocity window (before this one). */
    windowCount: number;
    windowStartedAt: Date | null;
    stakeEwma: Cents | null;
  };
  house: {
    /** Highest current exposure among the events of this bet (before this bet). */
    maxEventExposure: Cents;
    globalExposure: Cents;
  };
  now: Date;
}

export type SignalName =
  | 'playerExposure'
  | 'velocity'
  | 'stakeJump'
  | 'payout'
  | 'eventConcentration'
  | 'liveShare'
  | 'houseUtilization';

export interface Signal {
  /** Normalised intensity, 0..10_000 bps. */
  valueBps: number;
  weight: number;
  /** Points added to the 0..100 score. */
  points: number;
  detail: string;
}

export interface RiskScore {
  score: number;
  level: RiskLevel;
  signals: Record<SignalName, Signal>;
}

export type LimitCode =
  | 'STAKE_BELOW_MIN'
  | 'STAKE_ABOVE_MAX'
  | 'PAYOUT_ABOVE_MAX'
  | 'ODDS_ABOVE_MAX'
  | 'PLAYER_LIABILITY'
  | 'RISK_LEVEL_BLOCKED'
  | 'LIVE_BLOCKED';

export interface LimitCheck {
  code: LimitCode;
  passed: boolean;
  /** Effective limit after the level factor, as a decimal string. */
  limit: string;
  observed: string;
}

export interface LimitsResult {
  passed: boolean;
  /** First failing check, used as the rejection reason. */
  failed?: LimitCheck;
  checks: LimitCheck[];
  factorBps: number;
  /** Level whose factor capped the bet: the stricter of the bet's and the player's. */
  level: RiskLevel;
}
