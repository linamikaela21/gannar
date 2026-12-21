import { formatMoney, ODDS_SCALE, parseMoney, parseOdds, type Cents } from '../money';
import type { RiskConfig, RiskLevel } from '../risk-config';
import type { LimitCheck, LimitsResult, RiskInput, RiskScore, Signal, SignalName } from './types';
import { appliedLevel } from './player-level';

const FULL = 10_000; // 100 % in basis points

/** num / den in basis points, clamped to [0, 10_000]. A non-positive limit counts as full. */
function ratioBps(num: bigint, den: bigint): number {
  if (den <= 0n) return FULL;
  if (num <= 0n) return 0;
  const bps = (num * BigInt(FULL)) / den;
  return bps > BigInt(FULL) ? FULL : Number(bps);
}

function pct(bps: number): string {
  return `${(bps / 100).toFixed(1)} %`;
}

function windowActive(startedAt: Date | null, now: Date, windowSec: number): boolean {
  return startedAt !== null && now.getTime() - startedAt.getTime() < windowSec * 1000;
}

/**
 * Behaviour score 0..100 = Σ weight × signal (signal normalised to 0..1).
 * Pure function: same inputs, same score — which makes every decision reproducible.
 */
export function scoreRisk(input: RiskInput, config: RiskConfig): RiskScore {
  const { limits, signals: s, weights } = config;
  const playerLimit = parseMoney(limits.playerLiability);
  const eventLimit = parseMoney(limits.eventLiability);
  const globalLimit = parseMoney(limits.globalLiability);

  const exposureAfter = input.player.openLiability + input.liability;
  const requests =
    (windowActive(input.player.windowStartedAt, input.now, s.velocityWindowSec)
      ? input.player.windowCount
      : 0) + 1;

  let stakeJump = 0;
  let jumpDetail = 'no stake history';
  const ewma = input.player.stakeEwma;
  if (ewma !== null && ewma > 0n) {
    const ratioPct = (input.stake * 100n) / ewma;
    stakeJump =
      ratioPct <= 100n ? 0 : ratioBps(ratioPct - 100n, BigInt(s.stakeJumpSaturationPct - 100));
    jumpDetail = `stake ${formatMoney(input.stake)} vs usual ${formatMoney(ewma)} (x${(Number(ratioPct) / 100).toFixed(1)})`;
  }

  const eventAfter = input.house.maxEventExposure + input.liability;
  const globalAfter = input.house.globalExposure + input.liability;

  const raw: Record<SignalName, { valueBps: number; detail: string }> = {
    playerExposure: {
      valueBps: ratioBps(exposureAfter, playerLimit),
      detail: `open liability ${formatMoney(exposureAfter)} of ${limits.playerLiability}`,
    },
    velocity: {
      valueBps: Math.min(FULL, Math.floor((requests * FULL) / s.velocityThreshold)),
      detail: `${String(requests)} requests in ${String(s.velocityWindowSec)} s (threshold ${String(s.velocityThreshold)})`,
    },
    stakeJump: { valueBps: stakeJump, detail: jumpDetail },
    payout: {
      valueBps: ratioBps(input.potentialPayout, parseMoney(s.payoutReference)),
      detail: `potential payout ${formatMoney(input.potentialPayout)} vs reference ${s.payoutReference}`,
    },
    eventConcentration: {
      valueBps: ratioBps(eventAfter, eventLimit),
      detail: `event exposure ${formatMoney(eventAfter)} of ${limits.eventLiability}`,
    },
    liveShare: {
      valueBps:
        input.totalSelections > 0
          ? Math.floor((input.liveSelections * FULL) / input.totalSelections)
          : 0,
      detail: `${String(input.liveSelections)}/${String(input.totalSelections)} live selections`,
    },
    houseUtilization: {
      valueBps: ratioBps(globalAfter, globalLimit),
      detail: `house exposure ${formatMoney(globalAfter)} of ${limits.globalLiability}`,
    },
  };

  let weighted = 0;
  const signals = {} as Record<SignalName, Signal>;
  for (const name of Object.keys(raw) as SignalName[]) {
    const { valueBps, detail } = raw[name];
    const weight = weights[name];
    weighted += weight * valueBps;
    signals[name] = {
      valueBps,
      weight,
      points: Math.round((weight * valueBps) / 100) / 100,
      detail: `${detail} → ${pct(valueBps)}`,
    };
  }
  const score = Math.min(100, Math.round(weighted / FULL));
  return { score, level: levelFor(score, config), signals };
}

export function levelFor(score: number, config: RiskConfig): RiskLevel {
  const t = config.levelThresholds;
  if (score >= t.critical) return 'CRITICAL';
  if (score >= t.high) return 'HIGH';
  if (score >= t.medium) return 'MEDIUM';
  return 'LOW';
}

function scaled(limit: Cents, factorBps: number): Cents {
  return (limit * BigInt(factorBps)) / BigInt(FULL);
}

function formatOdds(odds: bigint): string {
  return formatMoney((odds * 100n) / ODDS_SCALE);
}

/**
 * Hard financial limits. Always evaluated, whatever the score: the score only tightens
 * stake / payout / player-liability caps through the level factor, and a live selection
 * tightens them again through the live factor (both multiply).
 * (Event, market and global exposure are enforced atomically in the database.)
 */
export function evaluateLimits(
  input: RiskInput,
  score: RiskScore,
  config: RiskConfig,
  playerLevel: RiskLevel = 'LOW',
): LimitsResult {
  const { limits } = config;
  const level = appliedLevel(score.level, playerLevel);
  const levelBps = config.levelFactorsBps[level];
  const live = input.liveSelections > 0;
  const liveBps = live ? config.liveFactorBps : FULL;
  const factorBps = Math.floor((levelBps * liveBps) / FULL);
  const maxOdds = input.odds.reduce((a, b) => (b > a ? b : a), 0n);
  const exposureAfter = input.player.openLiability + input.liability;

  const stakeMax = scaled(parseMoney(limits.maxStake), factorBps);
  const payoutMax = scaled(parseMoney(limits.maxPayout), factorBps);
  const playerMax = scaled(parseMoney(limits.playerLiability), factorBps);
  const minStake = parseMoney(limits.minStake);
  const oddsMax = parseOdds(limits.maxOdds);

  const checks: LimitCheck[] = [
    {
      code: 'RISK_LEVEL_BLOCKED',
      passed: levelBps > 0,
      limit: 'level factor > 0 %',
      observed:
        level === score.level && playerLevel === 'LOW'
          ? `${level} factor ${pct(levelBps)}`
          : `${level} factor ${pct(levelBps)} (apuesta ${score.level}, jugador ${playerLevel})`,
    },
    {
      code: 'LIVE_BLOCKED',
      passed: liveBps > 0,
      limit: 'live factor > 0 %',
      observed: live ? `live factor ${pct(liveBps)}` : 'no live selections',
    },
    {
      code: 'STAKE_BELOW_MIN',
      passed: input.stake >= minStake,
      limit: formatMoney(minStake),
      observed: formatMoney(input.stake),
    },
    {
      code: 'STAKE_ABOVE_MAX',
      passed: input.stake <= stakeMax,
      limit: formatMoney(stakeMax),
      observed: formatMoney(input.stake),
    },
    {
      code: 'PAYOUT_ABOVE_MAX',
      passed: input.potentialPayout <= payoutMax,
      limit: formatMoney(payoutMax),
      observed: formatMoney(input.potentialPayout),
    },
    {
      code: 'ODDS_ABOVE_MAX',
      passed: maxOdds <= oddsMax,
      limit: formatOdds(oddsMax),
      observed: formatOdds(maxOdds),
    },
    {
      code: 'PLAYER_LIABILITY',
      passed: exposureAfter <= playerMax,
      limit: formatMoney(playerMax),
      observed: formatMoney(exposureAfter),
    },
  ];
  const failed = checks.find((c) => !c.passed);
  return failed
    ? { passed: false, failed, checks, factorBps, level }
    : { passed: true, checks, factorBps, level };
}

/** Velocity window: keeps counting inside the window, restarts after it. */
export function nextWindow(
  startedAt: Date | null,
  count: number,
  now: Date,
  windowSec: number,
): { startedAt: Date; count: number } {
  return startedAt && windowActive(startedAt, now, windowSec)
    ? { startedAt, count: count + 1 }
    : { startedAt: now, count: 1 };
}

/** Exponentially weighted moving average of stakes (integer cents, alpha in bps). */
export function nextEwma(ewma: Cents | null, stake: Cents, alphaBps: number): Cents {
  if (ewma === null) return stake;
  return ewma + ((stake - ewma) * BigInt(alphaBps)) / BigInt(FULL);
}
