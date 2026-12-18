import { describe, expect, it } from 'vitest';
import { BET_EVENTS, BET_STATUSES, transition, type BetEvent, type BetStatus } from './bet-state';

type Expected = BetStatus | 'AWAITING_DEBIT' | 'INVALID';

// Full table: every status x every event.
const TABLE: Record<BetStatus, Record<BetEvent, Expected>> = {
  RESERVED: {
    DEBIT: 'DEBITED',
    SETTLE_WON: 'AWAITING_DEBIT',
    SETTLE_LOST: 'AWAITING_DEBIT',
    CANCEL: 'CANCELLED',
    EXPIRE: 'CANCELLED',
  },
  DEBITED: {
    DEBIT: 'INVALID',
    SETTLE_WON: 'SETTLED_WON',
    SETTLE_LOST: 'SETTLED_LOST',
    CANCEL: 'CANCELLED',
    EXPIRE: 'INVALID',
  },
  SETTLED_WON: {
    DEBIT: 'INVALID',
    SETTLE_WON: 'INVALID',
    SETTLE_LOST: 'INVALID',
    CANCEL: 'INVALID',
    EXPIRE: 'INVALID',
  },
  SETTLED_LOST: {
    DEBIT: 'INVALID',
    SETTLE_WON: 'INVALID',
    SETTLE_LOST: 'INVALID',
    CANCEL: 'INVALID',
    EXPIRE: 'INVALID',
  },
  CANCELLED: {
    DEBIT: 'INVALID',
    SETTLE_WON: 'INVALID',
    SETTLE_LOST: 'INVALID',
    CANCEL: 'INVALID',
    EXPIRE: 'INVALID',
  },
  REJECTED: {
    DEBIT: 'INVALID',
    SETTLE_WON: 'INVALID',
    SETTLE_LOST: 'INVALID',
    CANCEL: 'INVALID',
    EXPIRE: 'INVALID',
  },
};

describe('bet state machine', () => {
  const cases = BET_STATUSES.flatMap((s) => BET_EVENTS.map((e) => [s, e, TABLE[s][e]] as const));

  it('covers every status and event', () => {
    expect(cases).toHaveLength(BET_STATUSES.length * BET_EVENTS.length);
  });

  it.each(cases)('%s + %s -> %s', (status, event, expected) => {
    const result = transition(status, event);
    if (expected === 'INVALID') {
      expect(result).toEqual({ ok: false, reason: 'INVALID_TRANSITION' });
    } else if (expected === 'AWAITING_DEBIT') {
      expect(result).toEqual({ ok: false, reason: 'AWAITING_DEBIT' });
    } else {
      expect(result).toEqual({ ok: true, next: expected });
    }
  });
});
