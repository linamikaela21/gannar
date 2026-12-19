import { describe, expect, it } from 'vitest';
import {
  betResult,
  drawOutcome,
  findOffer,
  generateMatches,
  matchResult,
  OUTCOMES,
} from './fixtures';
import { isOdds } from './money';

describe('generateMatches', () => {
  it('is deterministic for a seed and changes with it', () => {
    expect(generateMatches(7)).toEqual(generateMatches(7));
    expect(generateMatches(7)).not.toEqual(generateMatches(8));
  });

  it('returns 6 matches with unique ids, two different teams and valid 1X2 odds', () => {
    const matches = generateMatches(42);
    expect(matches).toHaveLength(6);
    expect(new Set(matches.map((m) => m.eventId)).size).toBe(6);
    for (const m of matches) {
      expect(m.eventId).toMatch(/^[A-Za-z0-9._:-]+$/);
      expect(m.home).not.toBe(m.away);
      expect(m.markets.map((k) => k.outcome)).toEqual([...OUTCOMES]);
      for (const k of m.markets) {
        expect(k.market).toBe(`1X2:${k.outcome}`);
        expect(isOdds(k.odds)).toBe(true);
      }
    }
  });

  it('marks some matches as live', () => {
    const all = [1, 2, 3, 4, 5].flatMap((s) => generateMatches(s));
    expect(all.some((m) => m.isLive)).toBe(true);
    expect(all.some((m) => !m.isLive)).toBe(true);
  });
});

describe('matchResult / betResult', () => {
  it('gives every event a fixed result', () => {
    expect(OUTCOMES).toContain(matchResult('ev-1-0'));
    expect(matchResult('ev-1-0')).toBe(matchResult('ev-1-0'));
    const results = new Set(
      generateMatches(3)
        .concat(generateMatches(4))
        .map((m) => matchResult(m.eventId)),
    );
    expect(results.size).toBeGreaterThan(1);
  });

  it('wins only when every selection matches its event result', () => {
    const [a, b] = generateMatches(9);
    if (!a || !b) throw new Error('fixture');
    const hit = (id: string) => ({ eventId: id, market: `1X2:${matchResult(id)}` });
    const miss = (id: string) => ({
      eventId: id,
      market: `1X2:${OUTCOMES.find((o) => o !== matchResult(id)) ?? 'HOME'}`,
    });
    expect(betResult([hit(a.eventId)])).toBe('WON');
    expect(betResult([hit(a.eventId), hit(b.eventId)])).toBe('WON');
    expect(betResult([hit(a.eventId), miss(b.eventId)])).toBe('LOST');
    expect(betResult([miss(a.eventId)])).toBe('LOST');
  });
});

describe('findOffer', () => {
  it('resolves an offered market to the server odds and live flag', () => {
    const [m] = generateMatches(77);
    if (!m) throw new Error('fixture');
    const k = m.markets[1];
    if (!k) throw new Error('fixture');
    expect(findOffer(m.eventId, k.market)).toEqual({
      eventId: m.eventId,
      market: k.market,
      odds: k.odds,
      isLive: m.isLive,
    });
  });

  it('returns undefined for unknown events or markets', () => {
    expect(findOffer('any-event-i-choose', '1X2:HOME')).toBeUndefined();
    expect(findOffer('ev-77-6', '1X2:HOME')).toBeUndefined();
    expect(findOffer('ev-0-0', '1X2:HOME')).toBeUndefined();
    expect(findOffer('ev-77-0', '1X2:OVER')).toBeUndefined();
    expect(findOffer('ev-07-0', '1X2:HOME')).toBeUndefined();
  });
});

describe('drawOutcome', () => {
  it('maps a uniform draw to the outcomes weighted by their implied probability', () => {
    const [m] = generateMatches(5);
    if (!m) throw new Error('fixture');
    expect(drawOutcome(m, 0)).toBe('HOME');
    expect(drawOutcome(m, 0.999999)).toBe('AWAY');
    const counts = { HOME: 0, DRAW: 0, AWAY: 0 };
    for (let i = 0; i < 1000; i++) counts[drawOutcome(m, (i + 0.5) / 1000)]++;
    const weights = m.markets.map((k) => 1 / Number(k.odds));
    const total = weights.reduce((a, b) => a + b, 0);
    m.markets.forEach((k, i) => {
      expect(counts[k.outcome] / 1000).toBeCloseTo((weights[i] ?? 0) / total, 1);
    });
  });
});

describe('betResult with a result source', () => {
  it('uses the given resolver instead of the fixed hash', () => {
    const sel = [{ eventId: 'e1', market: '1X2:DRAW' }];
    expect(betResult(sel, () => 'DRAW')).toBe('WON');
    expect(betResult(sel, () => 'HOME')).toBe('LOST');
  });
});
