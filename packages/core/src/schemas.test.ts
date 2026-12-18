import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  cancelRequestSchema,
  debitRequestSchema,
  reserveRequestSchema,
  settleRequestSchema,
} from './schemas';

const statementExample = {
  reserveId: 'R-900213',
  playerId: 'P-1001',
  currency: 'USD',
  stake: '20.00',
  potentialPayout: '184.00',
  selections: [
    { eventId: 'E-55', market: 'Ganador del partido', odds: '2.30', isLive: false },
    { eventId: 'E-71', market: 'Más de 2.5 goles', odds: '4.00', isLive: true },
  ],
};

describe('reserveRequestSchema', () => {
  it('accepts the example from the statement', () => {
    expect(reserveRequestSchema.safeParse(statementExample).success).toBe(true);
  });

  it.each([
    ['numeric stake', { stake: 20 }],
    ['negative stake', { stake: '-1.00' }],
    ['zero stake', { stake: '0.00' }],
    ['3-decimals payout', { potentialPayout: '1.001' }],
    ['lowercase currency', { currency: 'usd' }],
    ['empty selections', { selections: [] }],
    ['bad reserveId', { reserveId: 'R 1; drop' }],
    [
      'duplicated selection',
      {
        selections: [
          { eventId: 'E-1', market: 'M', odds: '2.00', isLive: false },
          { eventId: 'E-1', market: 'M', odds: '2.00', isLive: false },
        ],
      },
    ],
    ['odds <= 1', { selections: [{ eventId: 'E-1', market: 'M', odds: '1.00', isLive: false }] }],
  ])('rejects %s', (_label, patch) => {
    expect(reserveRequestSchema.safeParse({ ...statementExample, ...patch }).success).toBe(false);
  });

  it('rejects unknown fields', () => {
    expect(reserveRequestSchema.safeParse({ ...statementExample, extra: 1 }).success).toBe(false);
  });
});

describe('other operations', () => {
  it('debit requires reserveId, playerId and amount', () => {
    expect(
      debitRequestSchema.safeParse({ reserveId: 'R-1', playerId: 'P-1', amount: '20.00' }).success,
    ).toBe(true);
    expect(debitRequestSchema.safeParse({ reserveId: 'R-1' }).success).toBe(false);
  });

  it('settle WON requires a payout; LOST forbids a positive payout', () => {
    const base = { reserveId: 'R-1', playerId: 'P-1' };
    expect(settleRequestSchema.safeParse({ ...base, result: 'WON', payout: '10.00' }).success).toBe(
      true,
    );
    expect(settleRequestSchema.safeParse({ ...base, result: 'WON' }).success).toBe(false);
    expect(settleRequestSchema.safeParse({ ...base, result: 'LOST' }).success).toBe(true);
    expect(settleRequestSchema.safeParse({ ...base, result: 'LOST', payout: '5.00' }).success).toBe(
      false,
    );
  });

  it('cancel requires reserveId and playerId', () => {
    expect(cancelRequestSchema.safeParse({ reserveId: 'R-1', playerId: 'P-1' }).success).toBe(true);
    expect(cancelRequestSchema.safeParse({ playerId: 'P-1' }).success).toBe(false);
  });
});

describe('canonicalJson', () => {
  it('is independent of key order', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: 'z' } })).toBe(
      canonicalJson({ a: { c: 'z', d: [1, { x: 1, y: 2 }] }, b: 1 }),
    );
  });

  it('keeps array order', () => {
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
  });
});
