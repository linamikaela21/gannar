import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './testing';
import { migrate } from './migrate';
import { createPlayer, getBalance } from './players';

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb(5);
});
afterAll(async () => {
  await db.close();
});

function pgCode(err: unknown): string | undefined {
  return (err as { code?: string }).code;
}

describe('schema and immutable ledger', () => {
  it('migrations are idempotent', async () => {
    await expect(migrate(db.pool)).resolves.toEqual([]);
  });

  it('creates a player with an initial deposit recorded in the ledger', async () => {
    await createPlayer(db.pool, { id: 'P-1', currency: 'USD', initialBalance: 10_000n });
    expect(await getBalance(db.pool, 'P-1')).toEqual({ available: 10_000n, reserved: 0n });
    const { rows } = await db.pool.query<{ kind: string; amount: string }>(
      `SELECT kind, amount FROM ledger_entries WHERE player_id = 'P-1'`,
    );
    expect(rows).toEqual([{ kind: 'DEPOSIT', amount: '100.00' }]);
  });

  it('the database rejects a negative available balance', async () => {
    await expect(
      db.pool.query(`UPDATE players SET available = available - 100.01 WHERE id = 'P-1'`),
    ).rejects.toSatisfy((e) => pgCode(e) === '23514');
    expect(await getBalance(db.pool, 'P-1')).toEqual({ available: 10_000n, reserved: 0n });
  });

  it('the database rejects a negative reserved balance', async () => {
    await expect(
      db.pool.query(`UPDATE players SET reserved = reserved - 1 WHERE id = 'P-1'`),
    ).rejects.toSatisfy((e) => pgCode(e) === '23514');
  });

  it.each([
    ['UPDATE', `UPDATE ledger_entries SET amount = 1`],
    ['DELETE', `DELETE FROM ledger_entries`],
    ['TRUNCATE', `TRUNCATE ledger_entries`],
  ])('ledger entries are append-only: %s is rejected', async (_op, sql) => {
    await expect(db.pool.query(sql)).rejects.toThrow(/append-only/);
    const { rows } = await db.pool.query(`SELECT 1 FROM ledger_entries`);
    expect(rows.length).toBeGreaterThan(0);
  });

  it('a ledger idempotency key cannot be written twice', async () => {
    await expect(
      db.pool.query(
        `INSERT INTO ledger_entries (player_id, kind, amount, available_after, reserved_after, idempotency_key)
         VALUES ('P-1', 'DEPOSIT', 1, 0, 0, 'deposit:P-1')`,
      ),
    ).rejects.toSatisfy((e) => pgCode(e) === '23505');
  });

  it('rejects unknown bet statuses', async () => {
    await expect(
      db.pool.query(
        `INSERT INTO bets (reserve_id, player_id, currency, stake, potential_payout, liability, status, selections)
         VALUES ('R-x', 'P-1', 'USD', 1, 2, 1, 'WHATEVER', '[]')`,
      ),
    ).rejects.toSatisfy((e) => pgCode(e) === '23514');
  });

  it('risk config history is append-only and seeded with version 1', async () => {
    const { rows } = await db.pool.query<{ version: number }>(
      `SELECT version FROM risk_config_versions`,
    );
    expect(rows).toEqual([{ version: 1 }]);
    await expect(db.pool.query(`DELETE FROM risk_config_versions`)).rejects.toThrow(/append-only/);
  });
});
