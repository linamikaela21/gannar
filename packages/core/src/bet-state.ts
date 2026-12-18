export const BET_STATUSES = [
  'RESERVED',
  'DEBITED',
  'SETTLED_WON',
  'SETTLED_LOST',
  'CANCELLED',
  'REJECTED',
] as const;
export type BetStatus = (typeof BET_STATUSES)[number];

export const BET_EVENTS = ['DEBIT', 'SETTLE_WON', 'SETTLE_LOST', 'CANCEL', 'EXPIRE'] as const;
export type BetEvent = (typeof BET_EVENTS)[number];

export type TransitionResult =
  | { ok: true; next: BetStatus }
  /** AWAITING_DEBIT: a settlement arrived before the debit; it must be kept and retried. */
  | { ok: false; reason: 'INVALID_TRANSITION' | 'AWAITING_DEBIT' };

const ALLOWED: Partial<Record<BetStatus, Partial<Record<BetEvent, BetStatus>>>> = {
  RESERVED: { DEBIT: 'DEBITED', CANCEL: 'CANCELLED', EXPIRE: 'CANCELLED' },
  DEBITED: { SETTLE_WON: 'SETTLED_WON', SETTLE_LOST: 'SETTLED_LOST', CANCEL: 'CANCELLED' },
};

export function transition(status: BetStatus, event: BetEvent): TransitionResult {
  const next = ALLOWED[status]?.[event];
  if (next) return { ok: true, next };
  if (status === 'RESERVED' && (event === 'SETTLE_WON' || event === 'SETTLE_LOST')) {
    return { ok: false, reason: 'AWAITING_DEBIT' };
  }
  return { ok: false, reason: 'INVALID_TRANSITION' };
}

export function isOpen(status: BetStatus): boolean {
  return status === 'RESERVED' || status === 'DEBITED';
}
