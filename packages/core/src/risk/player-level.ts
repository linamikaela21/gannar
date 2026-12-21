import { RISK_LEVELS, type RiskLevel } from '../risk-config';

/**
 * The player's own risk level, kept across requests (the per-request level only describes one
 * bet). It rises at once with a riskier request and only comes down one step after a full
 * decay period without requests at that level, so a burst of suspicious bets is not erased
 * by the next small one.
 */
export interface PlayerLevelState {
  /** null: never analysed. */
  level: RiskLevel | null;
  /** Last time the level was raised or confirmed by a request at that level. */
  since: Date | null;
}

const rank = (level: RiskLevel): number => RISK_LEVELS.indexOf(level);

export function nextPlayerLevel(
  state: PlayerLevelState,
  observed: RiskLevel,
  now: Date,
  decaySec: number,
): PlayerLevelState {
  if (state.level === null || rank(observed) >= rank(state.level)) {
    return { level: observed, since: now };
  }
  const since = state.since ?? now;
  if (now.getTime() - since.getTime() < decaySec * 1000) return state;
  const stepDown = RISK_LEVELS[Math.max(rank(state.level) - 1, rank(observed))] ?? observed;
  return { level: stepDown, since: now };
}

/** A manual override (ADMIN, audited) wins over the automatic level, up or down. */
export function effectivePlayerLevel(
  auto: RiskLevel | null,
  override: RiskLevel | null,
): RiskLevel {
  return override ?? auto ?? 'LOW';
}

/** Level whose factor caps a bet: the stricter of the bet's own level and the player's. */
export function appliedLevel(bet: RiskLevel, player: RiskLevel): RiskLevel {
  return rank(player) > rank(bet) ? player : bet;
}
