import type { BetStatus } from '@gannar/core';
import type pg from 'pg';
import type { ExposureClaim } from './exposure';

export interface LockedBet {
  reserveId: string;
  playerId: string;
  stake: string;
  potentialPayout: string;
  liability: string;
  status: BetStatus;
  exposureClaims: ExposureClaim[];
}

export interface WalletRow {
  available: string;
  reserved: string;
}

/** Lock order everywhere: player row first, then the bet row. Prevents deadlocks. */
export async function lockPlayer(
  client: pg.PoolClient,
  playerId: string,
): Promise<WalletRow | undefined> {
  const { rows } = await client.query<WalletRow>(
    'SELECT available, reserved FROM players WHERE id = $1 FOR UPDATE',
    [playerId],
  );
  return rows[0];
}

export async function lockBet(
  client: pg.PoolClient,
  reserveId: string,
): Promise<LockedBet | undefined> {
  const { rows } = await client.query<{
    reserve_id: string;
    player_id: string;
    stake: string;
    potential_payout: string;
    liability: string;
    status: BetStatus;
    exposure_claims: ExposureClaim[];
  }>(
    `SELECT reserve_id, player_id, stake, potential_payout, liability, status, exposure_claims
       FROM bets WHERE reserve_id = $1 FOR UPDATE`,
    [reserveId],
  );
  const r = rows[0];
  return (
    r && {
      reserveId: r.reserve_id,
      playerId: r.player_id,
      stake: r.stake,
      potentialPayout: r.potential_payout,
      liability: r.liability,
      status: r.status,
      exposureClaims: r.exposure_claims,
    }
  );
}

export interface Movement {
  playerId: string;
  reserveId: string;
  kind: 'RESERVE_RELEASE' | 'DEBIT' | 'REFUND' | 'PAYOUT' | 'SETTLE_LOSS';
  amount: string;
  availableDelta: string;
  reservedDelta: string;
  liabilityRelease: string;
}

/** Applies a balance change and appends its ledger entry (unique key = no double movement). */
export async function applyMovement(client: pg.PoolClient, m: Movement): Promise<WalletRow> {
  const { rows } = await client.query<WalletRow>(
    `UPDATE players
        SET available = available + $2, reserved = reserved + $3,
            open_liability = open_liability - $4, updated_at = now()
      WHERE id = $1
      RETURNING available, reserved`,
    [m.playerId, m.availableDelta, m.reservedDelta, m.liabilityRelease],
  );
  const after = rows[0];
  if (!after) throw new Error(`player ${m.playerId} vanished while locked`);
  await client.query(
    `INSERT INTO ledger_entries (player_id, reserve_id, kind, amount, available_after, reserved_after, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      m.playerId,
      m.reserveId,
      m.kind,
      m.amount,
      after.available,
      after.reserved,
      `${m.kind.toLowerCase()}:${m.reserveId}`,
    ],
  );
  return after;
}

export async function setBetStatus(
  client: pg.PoolClient,
  reserveId: string,
  status: BetStatus,
  payout?: string,
): Promise<void> {
  await client.query(
    `UPDATE bets SET status = $2, payout = COALESCE($3, payout), updated_at = now()
      WHERE reserve_id = $1`,
    [reserveId, status, payout ?? null],
  );
}
