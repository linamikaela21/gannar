import { debitRequestSchema, parseMoney, transition, type DebitRequest } from '@gannar/core';
import type pg from 'pg';
import { applyMovement, lockBet, lockPlayer, setBetStatus } from '../bets';
import { runIdempotent, validationError, type OperationResult, type Outcome } from '../idempotency';

/** Confirms the charge of an accepted reserve: reserved funds become committed (DEBIT). */
export async function debit(pool: pg.Pool, raw: unknown): Promise<OperationResult> {
  const parsed = debitRequestSchema.safeParse(raw);
  if (!parsed.success) return validationError(parsed.error.issues);
  const d = parsed.data;
  return runIdempotent(
    pool,
    { key: `debit:${d.reserveId}`, operation: 'debit', reserveId: d.reserveId, payload: d },
    (client) => apply(client, d),
  );
}

async function apply(client: pg.PoolClient, d: DebitRequest): Promise<Outcome> {
  const wallet = await lockPlayer(client, d.playerId);
  const bet = wallet ? await lockBet(client, d.reserveId) : undefined;
  if (!bet) {
    // The reserve may simply not have arrived yet: do not memoise this answer.
    return {
      httpStatus: 404,
      body: { error: 'UNKNOWN_RESERVE', reserveId: d.reserveId },
      transient: true,
    };
  }
  const conflict = (error: string, message: string): Outcome => ({
    httpStatus: 409,
    body: { error, message, reserveId: d.reserveId, betStatus: bet.status },
  });
  // A wrong player or amount is a mistake in this request, not a state of the bet: it changes
  // nothing and is not memoised, so it cannot burn the debit of the reserve for the right one.
  const mistake = (error: string, message: string): Outcome => ({
    ...conflict(error, message),
    transient: true,
  });
  if (bet.playerId !== d.playerId)
    return mistake('PLAYER_MISMATCH', 'Reserve belongs to another player');
  if (bet.status === 'REJECTED') return conflict('RESERVE_REJECTED', 'The reserve was rejected');
  if (parseMoney(d.amount) !== parseMoney(bet.stake)) {
    return mistake('AMOUNT_MISMATCH', `Reserved stake is ${bet.stake}`);
  }
  const t = transition(bet.status, 'DEBIT');
  if (!t.ok) return conflict('INVALID_TRANSITION', `Cannot debit a ${bet.status} bet`);

  const after = await applyMovement(client, {
    playerId: d.playerId,
    reserveId: d.reserveId,
    kind: 'DEBIT',
    amount: bet.stake,
    availableDelta: '0',
    reservedDelta: `-${bet.stake}`,
    liabilityRelease: '0',
  });
  await setBetStatus(client, d.reserveId, t.next);
  // A result that arrived early becomes processable now (lock order: player -> bet -> inbox).
  await client.query(
    `UPDATE settlement_inbox SET status = 'PENDING', next_attempt_at = now()
      WHERE reserve_id = $1 AND status = 'WAITING_DEBIT'`,
    [d.reserveId],
  );
  return {
    httpStatus: 200,
    body: { reserveId: d.reserveId, status: t.next, balance: after },
  };
}
