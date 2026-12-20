import { mulberry32 } from './fixtures';
import { formatMoney } from './money';
import type { Selection } from './schemas';

/**
 * Activity simulator: what a kind of player bets in one tick. Pure and seeded, so the browser
 * driven simulator (one tick per request, serverless-friendly) and the CLI share the same plans.
 */
export const SIM_PROFILES = [
  'casual',
  'high-roller',
  'burst',
  'odds-hunter',
  'live',
  'high-exposure',
] as const;
export type SimProfile = (typeof SIM_PROFILES)[number];

export const isSimProfile = (v: unknown): v is SimProfile =>
  typeof v === 'string' && (SIM_PROFILES as readonly string[]).includes(v);

export interface PlannedBet {
  stake: string;
  selections: Selection[];
}

/** What the planner needs from a match: its open markets and whether it is live. */
export interface SimMatch {
  eventId: string;
  isLive: boolean;
  markets: readonly { market: string; odds: string }[];
}
type Match = SimMatch;
type MarketOdds = SimMatch['markets'][number];

type Rand = () => number;

const int = (rand: Rand, min: number, max: number) => min + Math.floor(rand() * (max - min + 1));
const pickOne = <T>(rand: Rand, items: readonly T[]): T => {
  const item = items[Math.floor(rand() * items.length)];
  if (item === undefined) throw new Error('empty list');
  return item;
};
/** A stake between `min` and `max` whole units. */
const stake = (rand: Rand, min: number, max: number) =>
  formatMoney(BigInt(int(rand, min, max)) * 100n);

const selection = (m: Match, k: MarketOdds): Selection => ({
  eventId: m.eventId,
  market: k.market,
  odds: k.odds,
  isLive: m.isLive,
});
const anyMarket = (rand: Rand, m: Match) => selection(m, pickOne(rand, m.markets));
const highestOdds = (m: Match) => {
  const best = m.markets.reduce((a, b) => (Number(b.odds) > Number(a.odds) ? b : a));
  return selection(m, best);
};

/** `n` distinct matches in random order. */
function distinct(rand: Rand, matches: readonly Match[], n: number): Match[] {
  const pool = [...matches];
  const out: Match[] = [];
  while (out.length < n && pool.length > 0) {
    out.push(...pool.splice(Math.floor(rand() * pool.length), 1));
  }
  return out;
}

const repeat = (n: number, f: () => PlannedBet): PlannedBet[] => Array.from({ length: n }, f);

export function planBets(
  profile: SimProfile,
  matches: readonly Match[],
  seed: number,
): PlannedBet[] {
  if (matches.length === 0) throw new Error('planBets needs matches');
  const rand = mulberry32(seed);
  const single = (from: readonly Match[], min: number, max: number) => () => ({
    stake: stake(rand, min, max),
    selections: [anyMarket(rand, pickOne(rand, from))],
  });

  switch (profile) {
    case 'casual':
      return repeat(int(rand, 1, 3), single(matches, 2, 20));
    case 'high-roller':
      return repeat(int(rand, 1, 2), single(matches, 200, 900));
    case 'burst':
      return repeat(int(rand, 10, 14), single(matches, 1, 5));
    case 'odds-hunter':
      return repeat(int(rand, 1, 2), () => ({
        stake: stake(rand, 5, 25),
        selections: distinct(rand, matches, int(rand, 2, 3)).map(highestOdds),
      }));
    case 'live': {
      const live = matches.filter((m) => m.isLive);
      return repeat(int(rand, 2, 4), single(live.length > 0 ? live : matches, 10, 50));
    }
    case 'high-exposure': {
      const target = anyMarket(rand, pickOne(rand, matches));
      return repeat(int(rand, 3, 5), () => ({
        stake: stake(rand, 100, 300),
        selections: [target],
      }));
    }
  }
}
