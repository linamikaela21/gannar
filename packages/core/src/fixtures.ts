/**
 * Demo fixtures for the player front: matches with 1X2 odds generated from a seed (a new seed
 * per page load), and a fixed result per event so "finishing" a match is reproducible.
 */
export const OUTCOMES = ['HOME', 'DRAW', 'AWAY'] as const;
export type MatchOutcome = (typeof OUTCOMES)[number];

export interface MarketOdds {
  outcome: MatchOutcome;
  /** Value sent as `selection.market`, unique per event. */
  market: `1X2:${MatchOutcome}`;
  odds: string;
}

export interface Match {
  eventId: string;
  home: string;
  away: string;
  isLive: boolean;
  markets: MarketOdds[];
}

const TEAMS = [
  'Atlético Norte',
  'Deportivo Sur',
  'Racing Club Este',
  'Unión Oeste',
  'Estudiantes del Puerto',
  'Independiente Central',
  'Sporting Andino',
  'Real Pampa',
  'Defensores del Valle',
  'Ferro Ribereño',
  'Gimnasia Costera',
  'Huracán Serrano',
];

/** Bookmaker margin applied to the fair odds. */
const MARGIN = 1.06;
const MATCHES_PER_SEED = 6;

export function generateMatches(seed: number): Match[] {
  const rand = mulberry32(seed);
  const teams = shuffle(TEAMS, rand);
  return Array.from({ length: MATCHES_PER_SEED }, (_, i) => {
    const pHome = 0.2 + rand() * 0.45;
    const pDraw = 0.18 + rand() * 0.12;
    const pAway = Math.max(0.08, 1 - pHome - pDraw);
    const total = pHome + pDraw + pAway;
    const probabilities: Record<MatchOutcome, number> = {
      HOME: pHome / total,
      DRAW: pDraw / total,
      AWAY: pAway / total,
    };
    return {
      eventId: `ev-${String(seed)}-${String(i)}`,
      home: teams[2 * i] ?? 'Local',
      away: teams[2 * i + 1] ?? 'Visitante',
      isLive: rand() < 0.3,
      markets: OUTCOMES.map((outcome) => ({
        outcome,
        market: `1X2:${outcome}` as const,
        odds: toOdds(probabilities[outcome]),
      })),
    };
  });
}

/** The (fixed) final result of an event: same id, same result, on every server. */
export function matchResult(eventId: string): MatchOutcome {
  return OUTCOMES[fnv1a(eventId) % OUTCOMES.length] ?? 'HOME';
}

/** A bet (single or combo) wins only if every selection matches its event's result. */
export function betResult(
  selections: readonly { eventId: string; market: string }[],
): 'WON' | 'LOST' {
  return selections.every((s) => s.market === `1X2:${matchResult(s.eventId)}`) ? 'WON' : 'LOST';
}

function toOdds(probability: number): string {
  const odds = Math.max(1.05, Math.min(50, 1 / (probability * MARGIN)));
  return odds.toFixed(2);
}

/** Small seeded PRNG in [0, 1): same seed, same sequence. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: readonly T[], rand: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}
