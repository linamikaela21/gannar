import {
  type MatchOutcome,
  matchProbabilities,
  mulberry32,
  type Offer,
  OUTCOMES,
  shuffle,
  TEAMS,
  toOdds,
} from './fixtures';

/**
 * Scheduled matches of the player demo. Slot k kicks off at k × slotSec (Unix time) and is
 * live for liveSec; its teams and odds come from the slot number, so every server instance
 * builds the same match. Pre-match markets close at kick-off; live markets (own prices, wider
 * margin) are open only while the match is live; nothing is open once it ends.
 */
export interface DemoSchedule {
  /** A new match kicks off every slotSec. */
  slotSec: number;
  /** A match is offered (pre-match) this long before its kick-off. */
  leadSec: number;
  /** Duration of the live phase. */
  liveSec: number;
}

export const DEMO_SCHEDULE: DemoSchedule = { slotSec: 60, leadSec: 300, liveSec: 180 };

export type MatchState = 'UPCOMING' | 'LIVE' | 'FINISHED';

export interface DemoMarket {
  outcome: MatchOutcome;
  /** Value sent as `selection.market`: `1X2:HOME` pre-match, `LIVE:1X2:HOME` live. */
  market: string;
  odds: string;
}

export interface ScheduledMatch {
  eventId: string;
  home: string;
  away: string;
  startsAt: Date;
  endsAt: Date;
  markets: DemoMarket[];
  liveMarkets: DemoMarket[];
}

/** Bookmaker margins: in-play prices carry more margin (the price moves during the bet). */
const PRE_MATCH_MARGIN = 1.06;
const LIVE_MARGIN = 1.12;

export function scheduledMatch(slot: number, schedule: DemoSchedule): ScheduledMatch {
  const rand = mulberry32(slot);
  const [home = 'Local', away = 'Visitante'] = shuffle(TEAMS, rand);
  const p = matchProbabilities(rand);
  const startsAt = new Date(slot * schedule.slotSec * 1000);
  const markets = (prefix: string, margin: number): DemoMarket[] =>
    OUTCOMES.map((outcome) => ({
      outcome,
      market: `${prefix}1X2:${outcome}`,
      odds: toOdds(p[outcome], margin),
    }));
  return {
    eventId: `m-${String(slot)}`,
    home,
    away,
    startsAt,
    endsAt: new Date(startsAt.getTime() + schedule.liveSec * 1000),
    markets: markets('', PRE_MATCH_MARGIN),
    liveMarkets: markets('LIVE:', LIVE_MARGIN),
  };
}

/** Slots that kick off within the lead time after `now` (never past ones). */
export function slotsToOpen(now: Date, schedule: DemoSchedule): number[] {
  const slotMs = schedule.slotSec * 1000;
  const first = Math.floor(now.getTime() / slotMs) + 1;
  const last = Math.floor((now.getTime() + schedule.leadSec * 1000) / slotMs);
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

export function matchState(m: { startsAt: Date; endsAt: Date }, now: Date): MatchState {
  if (now < m.startsAt) return 'UPCOMING';
  if (now < m.endsAt) return 'LIVE';
  return 'FINISHED';
}

export type DemoOfferRefusal = 'NOT_OFFERED' | 'PREMATCH_CLOSED' | 'NOT_STARTED' | 'FINISHED';

/** The offer behind a market of a scheduled match at `now`, or why it cannot be bet. */
export function resolveDemoOffer(
  m: Pick<ScheduledMatch, 'eventId' | 'startsAt' | 'endsAt' | 'markets' | 'liveMarkets'>,
  market: string,
  now: Date,
): { ok: true; offer: Offer } | { ok: false; reason: DemoOfferRefusal } {
  const pre = m.markets.find((k) => k.market === market);
  const live = m.liveMarkets.find((k) => k.market === market);
  const k = pre ?? live;
  if (!k) return { ok: false, reason: 'NOT_OFFERED' };
  const state = matchState(m, now);
  if (state === 'FINISHED') return { ok: false, reason: 'FINISHED' };
  if (pre && state === 'LIVE') return { ok: false, reason: 'PREMATCH_CLOSED' };
  if (live && state === 'UPCOMING') return { ok: false, reason: 'NOT_STARTED' };
  return { ok: true, offer: { eventId: m.eventId, market, odds: k.odds, isLive: Boolean(live) } };
}
