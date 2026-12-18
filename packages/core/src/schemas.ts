import { z } from 'zod';
import { isMoney, isOdds, parseMoney } from './money';

const id = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9._:-]+$/, 'invalid identifier');

const money = z.string().refine(isMoney, 'invalid money (decimal string, max 2 decimals)');
const positiveMoney = z
  .string()
  .refine(
    (v) => isMoney(v) && parseMoney(v) > 0n,
    'invalid money (positive decimal, max 2 decimals)',
  );

export const selectionSchema = z.strictObject({
  eventId: id,
  market: z.string().trim().min(1).max(100),
  odds: z.string().refine(isOdds, 'invalid odds (decimal > 1 and < 1000)'),
  isLive: z.boolean(),
});

export const reserveRequestSchema = z
  .strictObject({
    reserveId: id,
    playerId: id,
    currency: z.string().regex(/^[A-Z]{3}$/),
    stake: positiveMoney,
    potentialPayout: positiveMoney,
    selections: z.array(selectionSchema).min(1).max(20),
  })
  .refine(
    (r) =>
      new Set(r.selections.map((s) => `${s.eventId}|${s.market}`)).size === r.selections.length,
    { error: 'duplicated selection', path: ['selections'] },
  );

export const debitRequestSchema = z.strictObject({
  reserveId: id,
  playerId: id,
  amount: positiveMoney,
});

export const settleRequestSchema = z
  .strictObject({
    reserveId: id,
    playerId: id,
    result: z.enum(['WON', 'LOST']),
    payout: money.optional(),
  })
  .refine(
    (s) =>
      s.result !== 'WON' ||
      (s.payout !== undefined && isMoney(s.payout) && parseMoney(s.payout) > 0n),
    {
      error: 'WON requires a positive payout',
      path: ['payout'],
    },
  )
  .refine(
    (s) =>
      s.result !== 'LOST' ||
      s.payout === undefined ||
      (isMoney(s.payout) && parseMoney(s.payout) === 0n),
    {
      error: 'LOST cannot carry a payout',
      path: ['payout'],
    },
  );

export const cancelRequestSchema = z.strictObject({
  reserveId: id,
  playerId: id,
  reason: z.string().max(200).optional(),
});

export type Selection = z.infer<typeof selectionSchema>;
export type ReserveRequest = z.infer<typeof reserveRequestSchema>;
export type DebitRequest = z.infer<typeof debitRequestSchema>;
export type SettleRequest = z.infer<typeof settleRequestSchema>;
export type CancelRequest = z.infer<typeof cancelRequestSchema>;

/** Deterministic JSON (sorted keys) used to hash payloads for idempotency. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
