import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ReserveRequest } from '@gannar/core';
import { createTestDb, type TestDb } from '../testing';
import { createPlayer, getBalance } from '../players';
import { reserve } from './reserve';

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb(60);
});
afterAll(async () => {
  await db.close();
});

let seq = 0;
async function newPlayer(balanceCents: bigint): Promise<string> {
  const id = `P-${String(++seq)}`;
  await createPlayer(db.pool, { id, currency: 'USD', initialBalance: balanceCents });
  return id;
}

function req(playerId: string, reserveId: string, stake = '20.00'): ReserveRequest {
  const payout = ((Number(stake) * 2.5 * 100) / 100).toFixed(2);
  return {
    reserveId,
    playerId,
    currency: 'USD',
    stake,
    potentialPayout: payout,
    selections: [{ eventId: 'E-1', market: 'Ganador del partido', odds: '2.50', isLive: false }],
  };
}

async function ledgerCount(reserveId: string): Promise<number> {
  const { rows } = await db.pool.query(`SELECT 1 FROM ledger_entries WHERE reserve_id = $1`, [
    reserveId,
  ]);
  return rows.length;
}

describe('reserve', () => {
  it('accepts a bet and moves the stake from available to reserved', async () => {
    const p = await newPlayer(10_000n);
    const res = await reserve(db.pool, req(p, 'R-ok'));
    expect(res.httpStatus).toBe(200);
    expect(res.body).toMatchObject({
      reserveId: 'R-ok',
      status: 'ACCEPTED',
      balance: { available: '80.00', reserved: '20.00' },
    });
    expect(await getBalance(db.pool, p)).toEqual({ available: 8_000n, reserved: 2_000n });
    expect(await ledgerCount('R-ok')).toBe(1);
  });

  it('rejects without funds and leaves the balance intact', async () => {
    const p = await newPlayer(1_000n);
    const res = await reserve(db.pool, req(p, 'R-poor', '20.00'));
    expect(res.httpStatus).toBe(200);
    expect(res.body).toMatchObject({ status: 'REJECTED', reasonCode: 'INSUFFICIENT_FUNDS' });
    expect(await getBalance(db.pool, p)).toEqual({ available: 1_000n, reserved: 0n });
    expect(await ledgerCount('R-poor')).toBe(0);
  });

  it('replays the original response for a retried request without moving money twice', async () => {
    const p = await newPlayer(10_000n);
    const first = await reserve(db.pool, req(p, 'R-retry'));
    const second = await reserve(db.pool, req(p, 'R-retry'));
    expect(second).toEqual({ ...first, replayed: true });
    expect(await getBalance(db.pool, p)).toEqual({ available: 8_000n, reserved: 2_000n });
    expect(await ledgerCount('R-retry')).toBe(1);
  });

  it('answers 409 when the same reserveId arrives with a different payload', async () => {
    const p = await newPlayer(10_000n);
    await reserve(db.pool, req(p, 'R-conflict', '20.00'));
    const res = await reserve(db.pool, req(p, 'R-conflict', '30.00'));
    expect(res.httpStatus).toBe(409);
    expect(res.body).toMatchObject({ error: 'IDEMPOTENCY_CONFLICT' });
    expect(await getBalance(db.pool, p)).toEqual({ available: 8_000n, reserved: 2_000n });
  });

  it('50 concurrent copies of the same request produce exactly one movement', async () => {
    const p = await newPlayer(10_000n);
    const results = await Promise.all(
      Array.from({ length: 50 }, () => reserve(db.pool, req(p, 'R-burst'))),
    );
    // jsonb reorders keys, so compare structurally rather than as strings.
    for (const r of results) expect(r.body).toEqual(results[0]?.body);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await ledgerCount('R-burst')).toBe(1);
    expect(await getBalance(db.pool, p)).toEqual({ available: 8_000n, reserved: 2_000n });
  });

  it('100 concurrent bets with funds for 10 accept exactly 10 and never go negative', async () => {
    const p = await newPlayer(20_000n); // 200.00 = 10 x 20.00
    const results = await Promise.all(
      Array.from({ length: 100 }, (_, i) => reserve(db.pool, req(p, `R-many-${String(i)}`))),
    );
    const accepted = results.filter((r) => r.body.status === 'ACCEPTED');
    const rejected = results.filter((r) => r.body.status === 'REJECTED');
    expect(accepted).toHaveLength(10);
    expect(rejected).toHaveLength(90);
    expect(rejected.every((r) => r.body.reasonCode === 'INSUFFICIENT_FUNDS')).toBe(true);
    expect(await getBalance(db.pool, p)).toEqual({ available: 0n, reserved: 20_000n });
  });

  it('rejects an unknown player', async () => {
    const res = await reserve(db.pool, req('P-ghost', 'R-ghost'));
    expect(res.body).toMatchObject({ status: 'REJECTED', reasonCode: 'UNKNOWN_PLAYER' });
  });

  it('rejects a currency different from the wallet currency', async () => {
    const p = await newPlayer(10_000n);
    const res = await reserve(db.pool, { ...req(p, 'R-eur'), currency: 'EUR' });
    expect(res.body).toMatchObject({ status: 'REJECTED', reasonCode: 'CURRENCY_MISMATCH' });
  });

  it('rejects a potential payout inconsistent with stake x odds', async () => {
    const p = await newPlayer(10_000n);
    const res = await reserve(db.pool, { ...req(p, 'R-inflated'), potentialPayout: '500.00' });
    expect(res.body).toMatchObject({ status: 'REJECTED', reasonCode: 'PAYOUT_MISMATCH' });
    expect(await getBalance(db.pool, p)).toEqual({ available: 10_000n, reserved: 0n });
  });

  it('answers 400 to an invalid payload without storing anything', async () => {
    const res = await reserve(db.pool, { reserveId: 'R-bad', stake: 20 });
    expect(res.httpStatus).toBe(400);
    expect(res.body).toMatchObject({ error: 'VALIDATION_ERROR' });
    const { rows } = await db.pool.query(`SELECT 1 FROM idempotency_keys WHERE reserve_id='R-bad'`);
    expect(rows).toHaveLength(0);
  });
});
