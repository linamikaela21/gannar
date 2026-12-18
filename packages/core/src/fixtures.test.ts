import { describe, expect, it } from 'vitest';
import { betResult, generateMatches, matchResult, OUTCOMES } from './fixtures';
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
