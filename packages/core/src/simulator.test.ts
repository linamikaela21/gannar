import { describe, expect, it } from 'vitest';
import { generateMatches } from './fixtures';
import { isOdds, parseMoney } from './money';
import { planBets, SIM_PROFILES, type SimProfile } from './simulator';

const matches = generateMatches(4242);
const cents = (v: string) => Number(parseMoney(v));

describe('planBets', () => {
  it('is deterministic for a seed and varies with it', () => {
    expect(planBets('casual', matches, 7)).toEqual(planBets('casual', matches, 7));
    expect(planBets('burst', matches, 7)).not.toEqual(planBets('burst', matches, 8));
  });

  it.each(SIM_PROFILES)('%s plans valid bets on the given matches', (profile: SimProfile) => {
    const bets = planBets(profile, matches, 11);
    expect(bets.length).toBeGreaterThan(0);
    const ids = new Set(matches.map((m) => m.eventId));
    for (const b of bets) {
      expect(cents(b.stake)).toBeGreaterThan(0);
      expect(b.selections.length).toBeGreaterThan(0);
      const events = b.selections.map((s) => s.eventId);
      expect(new Set(events).size).toBe(events.length); // a combo never repeats an event
      for (const s of b.selections) {
        expect(ids.has(s.eventId)).toBe(true);
        expect(isOdds(s.odds)).toBe(true);
      }
    }
  });

  it('casual: few small singles', () => {
    const bets = planBets('casual', matches, 3);
    expect(bets.length).toBeLessThanOrEqual(3);
    for (const b of bets) {
      expect(b.selections).toHaveLength(1);
      expect(cents(b.stake)).toBeLessThanOrEqual(2000);
    }
  });

  it('high-roller: big stakes', () => {
    for (const b of planBets('high-roller', matches, 3)) {
      expect(cents(b.stake)).toBeGreaterThanOrEqual(20_000);
    }
  });

  it('burst: many bets in one tick (velocity signal)', () => {
    expect(planBets('burst', matches, 3).length).toBeGreaterThanOrEqual(10);
  });

  it('odds-hunter: combos of the highest odds of each match', () => {
    for (const b of planBets('odds-hunter', matches, 3)) {
      expect(b.selections.length).toBeGreaterThanOrEqual(2);
      for (const s of b.selections) {
        const m = matches.find((x) => x.eventId === s.eventId);
        const max = Math.max(...(m?.markets ?? []).map((k) => Number(k.odds)));
        expect(Number(s.odds)).toBe(max);
      }
    }
  });

  it('live: only live matches (any match when none is live)', () => {
    const live = matches.filter((m) => m.isLive);
    for (const b of planBets('live', matches, 3)) {
      for (const s of b.selections) expect(s.isLive).toBe(live.length > 0);
    }
    const none = matches.map((m) => ({ ...m, isLive: false }));
    expect(planBets('live', none, 3).length).toBeGreaterThan(0);
  });

  it('high-exposure: concentrates on one event and outcome', () => {
    const bets = planBets('high-exposure', matches, 3);
    expect(bets.length).toBeGreaterThanOrEqual(3);
    const keys = new Set(bets.flatMap((b) => b.selections.map((s) => `${s.eventId}|${s.market}`)));
    expect(keys.size).toBe(1);
  });

  it('refuses an empty match list', () => {
    expect(() => planBets('casual', [], 1)).toThrow(/matches/);
  });
});
