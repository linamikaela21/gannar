import { formatMoney, parseMoney, type Cents } from '@gannar/core';
import type pg from 'pg';
import { withTransaction } from './tx';

export interface NewPlayer {
  id: string;
  currency: string;
  initialBalance: Cents;
  displayName?: string;
  profile?: string;
}

/** Creates a player and records the initial deposit in the ledger, atomically. */
export async function createPlayer(pool: pg.Pool, p: NewPlayer): Promise<void> {
  const amount = formatMoney(p.initialBalance);
  await withTransaction(pool, async (c) => {
    await c.query(
      `INSERT INTO players (id, currency, display_name, profile, available) VALUES ($1,$2,$3,$4,$5)`,
      [p.id, p.currency, p.displayName ?? null, p.profile ?? null, amount],
    );
    await c.query(
      `INSERT INTO ledger_entries (player_id, kind, amount, available_after, reserved_after, idempotency_key)
       VALUES ($1, 'DEPOSIT', $2, $2, 0, $3)`,
      [p.id, amount, `deposit:${p.id}`],
    );
  });
}

export interface Balance {
  available: Cents;
  reserved: Cents;
}

export async function getBalance(db: pg.Pool | pg.PoolClient, playerId: string): Promise<Balance> {
  const { rows } = await db.query<{ available: string; reserved: string }>(
    'SELECT available, reserved FROM players WHERE id = $1',
    [playerId],
  );
  const row = rows[0];
  if (!row) throw new Error(`Unknown player ${playerId}`);
  return { available: parseMoney(row.available), reserved: parseMoney(row.reserved) };
}
