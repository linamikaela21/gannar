import { cancelRequestSchema, transition, type CancelRequest } from '@gannar/core';
import type pg from 'pg';
import { applyMovement, lockBet, lockPlayer, setBetStatus } from '../bets';
import { releaseExposure } from '../exposure';
import { runIdempotent, validationError, type OperationResult, type Outcome } from '../idempotency';

/**
 * Voids a bet and returns the money:
 *  RESERVED -> CANCELLED (RESERVE_RELEASE), DEBITED -> CANCELLED (REFUND).
 * A cancel that arrives before its reserve leaves a tombstone so the late reserve is rejected.
 */
export async function cancel(pool: pg.Pool, raw: unknown): Promise<OperationResult> {
  const parsed = cancelRequestSchema.safeParse(raw);
  if (!parsed.success) return validationError(parsed.error.issues);
  const c = parsed.data;
  return runIdempotent(
    pool,
    { key: `cancel:${c.reserveId}`, operation: 'cancel', reserveId: c.reserveId, payload: c },
    (client) => apply(client, c),
  );
}

async function apply(client: pg.PoolClient, c: CancelRequest): Promise<Outcome> {
  const wallet = await lockPlayer(client, c.playerId);
  const bet = wallet ? await lockBet(client, c.reserveId) : undefined;
  // A wrong playerId changes nothing, so it is not memoised: the right cancel can still follow.
  const playerMismatch = (): Outcome => ({
    httpStatus: 409,
    body: {
      error: 'PLAYER_MISMATCH',
      message: 'Reserve belongs to another player',
      reserveId: c.reserveId,
    },
    transient: true,
  });
  if (!bet) {
    // Unknown player: the reserve may still exist (for its real owner). Never answer CANCELLED
    // nor leave a tombstone for a bet that stays open.
    if (!wallet) {
      const existing = await client.query('SELECT 1 FROM bets WHERE reserve_id = $1', [
        c.reserveId,
      ]);
      if (existing.rowCount !== 0) return playerMismatch();
    }
    await client.query(
      `INSERT INTO cancel_tombstones (reserve_id, player_id) VALUES ($1, $2)
       ON CONFLICT (reserve_id) DO NOTHING`,
      [c.reserveId, c.playerId],
    );
    return {
      httpStatus: 200,
      body: {
        reserveId: c.reserveId,
        status: 'CANCELLED',
        note: 'Reserve not received yet; it will be rejected if it arrives',
      },
    };
  }
  const conflict = (error: string, message: string): Outcome => ({
    httpStatus: 409,
    body: { error, message, reserveId: c.reserveId, betStatus: bet.status },
  });
  if (bet.playerId !== c.playerId) return playerMismatch();
  const t = transition(bet.status, 'CANCEL');
  if (!t.ok) return conflict('INVALID_TRANSITION', `Cannot cancel a ${bet.status} bet`);

  const after =
    bet.status === 'RESERVED'
      ? await applyMovement(client, {
          playerId: c.playerId,
          reserveId: c.reserveId,
          kind: 'RESERVE_RELEASE',
          amount: bet.stake,
          availableDelta: bet.stake,
          reservedDelta: `-${bet.stake}`,
          liabilityRelease: bet.liability,
        })
      : await applyMovement(client, {
          playerId: c.playerId,
          reserveId: c.reserveId,
          kind: 'REFUND',
          amount: bet.stake,
          availableDelta: bet.stake,
          reservedDelta: '0',
          liabilityRelease: bet.liability,
        });
  await releaseExposure(client, bet.exposureClaims);
  await setBetStatus(client, c.reserveId, t.next);
  return { httpStatus: 200, body: { reserveId: c.reserveId, status: t.next, balance: after } };
}
