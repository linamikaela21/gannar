import { describe, expect, it } from 'vitest';
import {
  DEMO_SCHEDULE,
  type DemoSchedule,
  matchState,
  resolveDemoOffer,
  scheduledMatch,
  slotsToOpen,
} from './demo-schedule';
import { betResult } from './fixtures';

const S: DemoSchedule = { slotSec: 60, leadSec: 300, liveSec: 180 };
const at = (iso: string) => new Date(iso);

describe('demo schedule', () => {
  it('defaults to a new match every minute, open 5 min before kick-off, 3 min live', () => {
    expect(DEMO_SCHEDULE).toEqual({ slotSec: 60, leadSec: 300, liveSec: 180 });
  });

  it('slot k starts at k × slot and ends liveSec later; the match is the same for every caller', () => {
    const k = 29_000_000;
    const m = scheduledMatch(k, S);
    expect(m.eventId).toBe(`m-${String(k)}`);
    expect(m.startsAt.getTime()).toBe(k * 60_000);
    expect(m.endsAt.getTime() - m.startsAt.getTime()).toBe(180_000);
    expect(m.home).not.toBe(m.away);
    expect(scheduledMatch(k, S)).toEqual(m);
  });

  it('has pre-match 1X2 markets and live markets with a wider margin', () => {
    const m = scheduledMatch(12_345, S);
    expect(m.markets.map((k) => k.market)).toEqual(['1X2:HOME', '1X2:DRAW', '1X2:AWAY']);
    expect(m.liveMarkets.map((k) => k.market)).toEqual([
      'LIVE:1X2:HOME',
      'LIVE:1X2:DRAW',
      'LIVE:1X2:AWAY',
    ]);
    const margin = (ks: { odds: string }[]) => ks.reduce((a, k) => a + 1 / Number(k.odds), 0);
    expect(margin(m.liveMarkets)).toBeGreaterThan(margin(m.markets));
  });

  it('opens the slots that kick off within the lead time, never past ones', () => {
    // 12:00:30 → kick-offs at 12:01 … 12:05 (lead 300 s)
    const now = at('2026-12-19T12:00:30Z');
    const slots = slotsToOpen(now, S);
    expect(slots).toHaveLength(5);
    expect(new Date((slots[0] ?? 0) * 60_000).toISOString()).toBe('2026-12-19T12:01:00.000Z');
    expect(new Date((slots[4] ?? 0) * 60_000).toISOString()).toBe('2026-12-19T12:05:00.000Z');
  });
});

describe('matchState', () => {
  const m = { startsAt: at('2026-12-19T12:00:00Z'), endsAt: at('2026-12-19T12:03:00Z') };

  it.each([
    ['2026-12-19T11:59:59.999Z', 'UPCOMING'],
    ['2026-12-19T12:00:00Z', 'LIVE'],
    ['2026-12-19T12:02:59.999Z', 'LIVE'],
    ['2026-12-19T12:03:00Z', 'FINISHED'],
  ] as const)('at %s the match is %s', (now, state) => {
    expect(matchState(m, at(now))).toBe(state);
  });
});

describe('resolveDemoOffer', () => {
  const m = scheduledMatch(Date.parse('2026-12-19T12:00:00Z') / 60_000, S);
  const before = at('2026-12-19T11:58:00Z');
  const during = at('2026-12-19T12:01:00Z');
  const after = at('2026-12-19T12:03:00Z');
  const first = <T>(items: T[]): T => {
    const [x] = items;
    if (x === undefined) throw new Error('no markets');
    return x;
  };

  it('accepts a pre-match market before kick-off, with the server odds and isLive false', () => {
    const pre = first(m.markets);
    expect(resolveDemoOffer(m, pre.market, before)).toEqual({
      ok: true,
      offer: { eventId: m.eventId, market: pre.market, odds: pre.odds, isLive: false },
    });
  });

  it('accepts a live market while the match is live, with isLive true', () => {
    const live = first(m.liveMarkets);
    expect(resolveDemoOffer(m, live.market, during)).toEqual({
      ok: true,
      offer: { eventId: m.eventId, market: live.market, odds: live.odds, isLive: true },
    });
  });

  it.each([
    ['a pre-match market after kick-off', '1X2:HOME', during, 'PREMATCH_CLOSED'],
    ['a live market before kick-off', 'LIVE:1X2:HOME', before, 'NOT_STARTED'],
    ['a pre-match market after the end', '1X2:HOME', after, 'FINISHED'],
    ['a live market after the end', 'LIVE:1X2:HOME', after, 'FINISHED'],
    ['a market never offered', '1X2:OVER', before, 'NOT_OFFERED'],
  ] as const)('refuses %s', (_, market, now, reason) => {
    expect(resolveDemoOffer(m, market, now)).toEqual({ ok: false, reason });
  });
});

describe('betResult with live markets', () => {
  it('a live selection wins on the same outcome as its pre-match market', () => {
    const resultOf = () => 'DRAW' as const;
    expect(betResult([{ eventId: 'm-1', market: 'LIVE:1X2:DRAW' }], resultOf)).toBe('WON');
    expect(betResult([{ eventId: 'm-1', market: 'LIVE:1X2:HOME' }], resultOf)).toBe('LOST');
    expect(
      betResult(
        [
          { eventId: 'm-1', market: '1X2:DRAW' },
          { eventId: 'm-2', market: 'LIVE:1X2:DRAW' },
        ],
        resultOf,
      ),
    ).toBe('WON');
  });
});
