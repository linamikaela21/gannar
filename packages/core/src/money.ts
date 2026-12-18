/**
 * Money is handled as integer cents in `bigint` (never float). The DB stores NUMERIC(18,2).
 * Odds are fixed point with 4 decimals (ODDS_SCALE).
 */
export type Cents = bigint;

const MONEY_RE = /^(\d{1,13})(?:\.(\d{1,2}))?$/;
const ODDS_RE = /^(\d{1,3})(?:\.(\d{1,4}))?$/;

export const ODDS_SCALE = 10_000n;
export const MAX_ODDS = 1000n * ODDS_SCALE;

export function parseMoney(input: string): Cents {
  if (typeof input !== 'string') throw new Error('Invalid money: expected a decimal string');
  const m = MONEY_RE.exec(input);
  if (!m) throw new Error(`Invalid money: ${JSON.stringify(input)}`);
  const units = BigInt(m[1] ?? '0');
  const decimals = BigInt((m[2] ?? '').padEnd(2, '0'));
  return units * 100n + decimals;
}

export function isMoney(input: unknown): input is string {
  return typeof input === 'string' && MONEY_RE.test(input);
}

export function formatMoney(cents: Cents): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const units = abs / 100n;
  const decimals = (abs % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${units.toString()}.${decimals}`;
}

/** Parses decimal odds (> 1, < 1000, up to 4 decimals) into ODDS_SCALE fixed point. */
export function parseOdds(input: string): bigint {
  const m = typeof input === 'string' ? ODDS_RE.exec(input) : null;
  if (!m) throw new Error(`Invalid odds: ${JSON.stringify(input)}`);
  const value = BigInt(m[1] ?? '0') * ODDS_SCALE + BigInt((m[2] ?? '').padEnd(4, '0'));
  if (value <= ODDS_SCALE || value >= MAX_ODDS) throw new Error(`Invalid odds: ${input}`);
  return value;
}

export function isOdds(input: unknown): input is string {
  if (typeof input !== 'string') return false;
  try {
    parseOdds(input);
    return true;
  } catch {
    return false;
  }
}

/** stake × Π odds, rounded down to the cent (the house never over-pays by rounding). */
export function computePayout(stake: Cents, odds: readonly bigint[]): Cents {
  let numerator = stake;
  let denominator = 1n;
  for (const o of odds) {
    numerator *= o;
    denominator *= ODDS_SCALE;
  }
  return numerator / denominator;
}

export function minCents(a: Cents, b: Cents): Cents {
  return a < b ? a : b;
}

export function maxCents(a: Cents, b: Cents): Cents {
  return a > b ? a : b;
}
