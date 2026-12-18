import { describe, expect, it } from 'vitest';
import { computePayout, formatMoney, parseMoney, parseOdds } from './money';

describe('parseMoney', () => {
  it.each([
    ['20.00', 2000n],
    ['20', 2000n],
    ['20.5', 2050n],
    ['0.01', 1n],
    ['0', 0n],
    ['9999999999999.99', 999999999999999n],
  ])('parses %s into %s cents', (input, cents) => {
    expect(parseMoney(input)).toBe(cents);
  });

  it.each(['20.001', '-1.00', 'abc', '', ' 20', '1e3', '20.', '.5', '0x10', '1,00'])(
    'rejects %j',
    (input) => {
      expect(() => parseMoney(input)).toThrow(/invalid money/i);
    },
  );

  it('rejects numbers to avoid float precision loss', () => {
    expect(() => parseMoney(20 as unknown as string)).toThrow(/invalid money/i);
  });
});

describe('formatMoney', () => {
  it.each([
    [2000n, '20.00'],
    [1n, '0.01'],
    [0n, '0.00'],
    [18400n, '184.00'],
    [-150n, '-1.50'],
  ])('formats %s as %s', (cents, text) => {
    expect(formatMoney(cents)).toBe(text);
  });
});

describe('parseOdds', () => {
  it('parses decimal odds into 1e4 fixed point', () => {
    expect(parseOdds('2.30')).toBe(23000n);
    expect(parseOdds('1.0125')).toBe(10125n);
  });

  it.each(['1.00', '0.5', '-2', 'x', '2.12345', '1001'])('rejects %j', (input) => {
    expect(() => parseOdds(input)).toThrow(/invalid odds/i);
  });
});

describe('computePayout', () => {
  it('multiplies stake by every selection odds (example from the statement)', () => {
    expect(computePayout(2000n, [parseOdds('2.30'), parseOdds('4.00')])).toBe(18400n);
  });

  it('rounds down to the cent so the house never over-pays', () => {
    // 10.00 * 1.333 = 13.33
    expect(computePayout(1000n, [parseOdds('1.333')])).toBe(1333n);
    // 0.01 * 1.5 = 0.015 -> 0.01
    expect(computePayout(1n, [parseOdds('1.5')])).toBe(1n);
  });
});
