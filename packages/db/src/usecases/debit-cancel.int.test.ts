import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ReserveRequest } from '@gannar/core';
import { createTestDb, type TestDb } from '../testing';
import { createPlayer, getBalance } from '../players';
import { reserve } from './reserve';
import { debit } from './debit';
import { cancel } from './cancel';
import { verifyLedger } from './verify';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb(60);
});
afterAll(async () => {
  await db.close();
});

let seq = 0;
async function newPlayer(balance = 10_000n): Promise<string> {
  const id = `P-${String(++seq)}`;
  await createPlayer(db.pool, { id, currency: 'USD', initialBalance: balance });
  return id;
}

function bet(playerId: string, reserveId: string): ReserveRequest {
  return {
    reserveId,
    playerId,
    currency: 'USD',
    stake: '20.00',
    potentialPayout: '50.00',
    selections: [{ eventId: 'E-1', market: 'Ganador del partido', odds: '2.50', isLive: false }],
  };
}

const debitReq = (playerId: string, reserveId: string, amount = '20.00') => ({
  reserveId,
  playerId,
  amount,
});
const cancelReq = (playerId: string, reserveId: string) => ({ reserveId, playerId });

async function kinds(reserveId: string): Promise<string[]> {
  const { rows } = await db.pool.query<{ kind: string }>(
    'SELECT kind FROM ledger_entries WHERE reserve_id = $1 ORDER BY id',
    [reserveId],
  );
  return rows.map((r) => r.kind);
}

describe('debit', () => {
  it('confirms the charge: reserved funds become committed', async () => {
    const p = await newPlayer();
    await reserve(db.pool, bet(p, 'R-d1'));
    const res = await debit(db.pool, debitReq(p, 'R-d1'));
    expect(res.httpStatus).toBe(200);
    expect(res.body).toMatchObject({ status: 'DEBITED', balance: { available: '80.00' } });
    expect(await getBalance(db.pool, p)).toEqual({ available: 8_000n, reserved: 0n });
    expect(await kinds('R-d1')).toEqual(['RESERVE', 'DEBIT']);
  });

  it('20 concurrent retries produce a single DEBIT movement', async () => {
    const p = await newPlayer();
    await reserve(db.pool, bet(p, 'R-d2'));
    const results = await Promise.all(
      Array.from({ length: 20 }, () => debit(db.pool, debitReq(p, 'R-d2'))),
    );
    expect(results.every((r) => r.httpStatus === 200)).toBe(true);
    expect(await kinds('R-d2')).toEqual(['RESERVE', 'DEBIT']);
    expect(await getBalance(db.pool, p)).toEqual({ available: 8_000n, reserved: 0n });
  });

  it('answers 404 for an unknown reserve and lets a later retry succeed', async () => {
    const p = await newPlayer();
    const early = await debit(db.pool, debitReq(p, 'R-d3'));
    expect(early.httpStatus).toBe(404);
    expect(early.body).toMatchObject({ error: 'UNKNOWN_RESERVE' });
    await reserve(db.pool, bet(p, 'R-d3'));
    const later = await debit(db.pool, debitReq(p, 'R-d3'));
    expect(later.httpStatus).toBe(200);
  });

  it('refuses to debit a rejected reserve', async () => {
    const p = await newPlayer(100n); // not enough for 20.00
    await reserve(db.pool, bet(p, 'R-d4'));
    const res = await debit(db.pool, debitReq(p, 'R-d4'));
    expect(res.httpStatus).toBe(409);
    expect(res.body).toMatchObject({ error: 'RESERVE_REJECTED' });
    expect(await getBalance(db.pool, p)).toEqual({ available: 100n, reserved: 0n });
  });

  it('refuses an amount different from the reserved stake', async () => {
    const p = await newPlayer();
    await reserve(db.pool, bet(p, 'R-d5'));
    const res = await debit(db.pool, debitReq(p, 'R-d5', '25.00'));
    expect(res.httpStatus).toBe(409);
    expect(res.body).toMatchObject({ error: 'AMOUNT_MISMATCH' });
  });

  it('refuses a debit sent for another player', async () => {
    const p = await newPlayer();
    const other = await newPlayer();
    await reserve(db.pool, bet(p, 'R-d6'));
    const res = await debit(db.pool, debitReq(other, 'R-d6'));
    expect(res.httpStatus).toBe(409);
    expect(res.body).toMatchObject({ error: 'PLAYER_MISMATCH' });
  });
});

describe('cancel', () => {
  it('releases a reserved bet back to available', async () => {
    const p = await newPlayer();
    await reserve(db.pool, bet(p, 'R-c1'));
    const res = await cancel(db.pool, cancelReq(p, 'R-c1'));
    expect(res.body).toMatchObject({ status: 'CANCELLED' });
    expect(await getBalance(db.pool, p)).toEqual({ available: 10_000n, reserved: 0n });
    expect(await kinds('R-c1')).toEqual(['RESERVE', 'RESERVE_RELEASE']);
  });

  it('refunds a debited bet exactly once under concurrent retries', async () => {
    const p = await newPlayer();
    await reserve(db.pool, bet(p, 'R-c2'));
    await debit(db.pool, debitReq(p, 'R-c2'));
    await Promise.all(Array.from({ length: 20 }, () => cancel(db.pool, cancelReq(p, 'R-c2'))));
    expect(await kinds('R-c2')).toEqual(['RESERVE', 'DEBIT', 'REFUND']);
    expect(await getBalance(db.pool, p)).toEqual({ available: 10_000n, reserved: 0n });
  });

  it('a concurrent debit and cancel never both move money', async () => {
    const p = await newPlayer();
    await reserve(db.pool, bet(p, 'R-c3'));
    await Promise.all([debit(db.pool, debitReq(p, 'R-c3')), cancel(db.pool, cancelReq(p, 'R-c3'))]);
    const k = await kinds('R-c3');
    expect([
      ['RESERVE', 'DEBIT', 'REFUND'],
      ['RESERVE', 'RESERVE_RELEASE'],
    ]).toContainEqual(k);
    expect(await getBalance(db.pool, p)).toEqual({ available: 10_000n, reserved: 0n });
  });

  it('a cancel received before its reserve makes the reserve be rejected', async () => {
    const p = await newPlayer();
    const c = await cancel(db.pool, cancelReq(p, 'R-c4'));
    expect(c.httpStatus).toBe(200);
    const r = await reserve(db.pool, bet(p, 'R-c4'));
    expect(r.body).toMatchObject({ status: 'REJECTED', reasonCode: 'CANCELLED_BEFORE_RESERVE' });
    expect(await getBalance(db.pool, p)).toEqual({ available: 10_000n, reserved: 0n });
  });
});

describe('verifyLedger', () => {
  it('reports no violations after all the activity above', async () => {
    expect(await verifyLedger(db.pool)).toEqual({ ok: true, violations: [] });
  });

  it('detects exposure counters that do not match the open bets', async () => {
    const p = await newPlayer();
    await reserve(db.pool, bet(p, 'R-v1'));
    await db.pool.query(
      `UPDATE exposure_shards SET used = used + 5 WHERE scope = 'event' AND scope_key = 'E-1' AND shard = 0`,
    );
    const report = await verifyLedger(db.pool);
    expect(report.violations).toContainEqual(
      expect.objectContaining({ type: 'EXPOSURE_MISMATCH' }),
    );
    await db.pool.query(
      `UPDATE exposure_shards SET used = used - 5 WHERE scope = 'event' AND scope_key = 'E-1' AND shard = 0`,
    );
  });

  it('detects a balance that does not match the ledger', async () => {
    const p = await newPlayer();
    await db.pool.query('UPDATE players SET available = available + 1 WHERE id = $1', [p]);
    const report = await verifyLedger(db.pool);
    expect(report.ok).toBe(false);
    expect(report.violations).toContainEqual(
      expect.objectContaining({ type: 'BALANCE_MISMATCH', playerId: p }),
    );
  });
});
