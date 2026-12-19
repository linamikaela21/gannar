import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ReserveRequest } from '@gannar/core';
import { createTestDb, type TestDb } from '../testing';
import { createPlayer, getBalance } from '../players';
import { reserve } from './reserve';
import { debit } from './debit';
import { cancel } from './cancel';
import { processSettlement, settle } from './settle';
import { verifyLedger } from './verify';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb(60);
});
afterAll(async () => {
  await db.close();
});

let seq = 0;
async function setup(opts: { debit?: boolean } = {}): Promise<{ p: string; r: string }> {
  const n = String(++seq);
  const p = `P-${n}`;
  const r = `R-${n}`;
  await createPlayer(db.pool, { id: p, currency: 'USD', initialBalance: 10_000n });
  const req: ReserveRequest = {
    reserveId: r,
    playerId: p,
    currency: 'USD',
    stake: '20.00',
    potentialPayout: '50.00',
    selections: [{ eventId: 'E-s', market: 'Ganador', odds: '2.50', isLive: false }],
  };
  expect((await reserve(db.pool, req)).body.status).toBe('ACCEPTED');
  if (opts.debit !== false) await debit(db.pool, { reserveId: r, playerId: p, amount: '20.00' });
  return { p, r };
}

const won = (p: string, r: string, payout = '50.00') => ({
  reserveId: r,
  playerId: p,
  result: 'WON',
  payout,
});
const lost = (p: string, r: string) => ({ reserveId: r, playerId: p, result: 'LOST' });

async function inbox(
  r: string,
): Promise<{ status: string; last_error: string | null } | undefined> {
  const { rows } = await db.pool.query<{ status: string; last_error: string | null }>(
    'SELECT status, last_error FROM settlement_inbox WHERE reserve_id = $1',
    [r],
  );
  return rows[0];
}

async function kinds(r: string): Promise<string[]> {
  const { rows } = await db.pool.query<{ kind: string }>(
    'SELECT kind FROM ledger_entries WHERE reserve_id = $1 ORDER BY id',
    [r],
  );
  return rows.map((x) => x.kind);
}

describe('settle: persisted before acknowledging', () => {
  it('acknowledges with 202 only after the result is stored', async () => {
    const { p, r } = await setup();
    const res = await settle(db.pool, won(p, r));
    expect(res.httpStatus).toBe(202);
    expect(res.body).toMatchObject({ reserveId: r, status: 'RECEIVED' });
    expect(await inbox(r)).toMatchObject({ status: 'PENDING' });
  });

  it('a winning settlement pays once and releases the bet exposure', async () => {
    const { p, r } = await setup();
    await settle(db.pool, won(p, r));
    expect(await processSettlement(db.pool, r)).toMatchObject({ status: 'DONE' });
    expect(await getBalance(db.pool, p)).toEqual({ available: 13_000n, reserved: 0n });
    expect(await kinds(r)).toEqual(['RESERVE', 'DEBIT', 'PAYOUT']);
    expect(await verifyLedger(db.pool)).toEqual({ ok: true, violations: [] });
  });

  it('a losing settlement moves no money but closes the bet', async () => {
    const { p, r } = await setup();
    await settle(db.pool, lost(p, r));
    expect(await processSettlement(db.pool, r)).toMatchObject({ status: 'DONE' });
    expect(await getBalance(db.pool, p)).toEqual({ available: 8_000n, reserved: 0n });
    expect(await kinds(r)).toEqual(['RESERVE', 'DEBIT', 'SETTLE_LOSS']);
  });

  it('a settlement writes its effects in one round trip (worker throughput is round-trip bound)', async () => {
    const { p, r } = await setup();
    await settle(db.pool, won(p, r));
    // Counts every statement sent to the database, through the pool or a checked-out client.
    let trips = 0;
    const counting = <T extends object>(obj: T): T =>
      new Proxy(obj, {
        get(target, prop) {
          const v: unknown = Reflect.get(target, prop);
          if (typeof v !== 'function') return v;
          const f = v as (...a: unknown[]) => unknown;
          if (prop === 'query') {
            return (...a: unknown[]) => {
              trips++;
              return f.apply(target, a);
            };
          }
          if (prop === 'connect') {
            return async (...a: unknown[]) => counting((await f.apply(target, a)) as object);
          }
          return f.bind(target);
        },
      });
    const counted = counting(db.pool);
    expect(await processSettlement(counted, r)).toMatchObject({ status: 'DONE' });
    // peek, BEGIN, 3 locks (player, bet, inbox row), 3 exposure releases, 1 write, COMMIT.
    expect(trips).toBe(10);
    expect(await getBalance(db.pool, p)).toEqual({ available: 13_000n, reserved: 0n });
    expect(await kinds(r)).toEqual(['RESERVE', 'DEBIT', 'PAYOUT']);
    expect(await inbox(r)).toMatchObject({ status: 'DONE', last_error: null });
    expect(await verifyLedger(db.pool)).toEqual({ ok: true, violations: [] });
  });

  it('20 concurrent retries + 20 concurrent processors pay exactly once', async () => {
    const { p, r } = await setup();
    await Promise.all(Array.from({ length: 20 }, () => settle(db.pool, won(p, r))));
    await Promise.all(Array.from({ length: 20 }, () => processSettlement(db.pool, r)));
    expect(await kinds(r)).toEqual(['RESERVE', 'DEBIT', 'PAYOUT']);
    expect(await getBalance(db.pool, p)).toEqual({ available: 13_000n, reserved: 0n });
  });

  it('answers 409 when the same reserve is settled with another result', async () => {
    const { p, r } = await setup();
    await settle(db.pool, won(p, r));
    const res = await settle(db.pool, lost(p, r));
    expect(res.httpStatus).toBe(409);
    expect(res.body).toMatchObject({ error: 'IDEMPOTENCY_CONFLICT' });
  });
});

describe('settle: out of order', () => {
  it('a settlement that arrives before the debit waits, then pays after the debit', async () => {
    const { p, r } = await setup({ debit: false });
    expect((await settle(db.pool, won(p, r))).httpStatus).toBe(202);
    expect(await processSettlement(db.pool, r)).toMatchObject({ status: 'WAITING_DEBIT' });
    expect(await getBalance(db.pool, p)).toEqual({ available: 8_000n, reserved: 2_000n });

    await debit(db.pool, { reserveId: r, playerId: p, amount: '20.00' });
    expect(await processSettlement(db.pool, r)).toMatchObject({ status: 'DONE' });
    expect(await getBalance(db.pool, p)).toEqual({ available: 13_000n, reserved: 0n });
  });

  it('a settlement for a reserve that has not arrived is kept, never lost', async () => {
    const res = await settle(db.pool, won('P-x', 'R-unknown'));
    expect(res.httpStatus).toBe(202);
    expect(await processSettlement(db.pool, 'R-unknown')).toMatchObject({ status: 'PENDING' });
    expect(await inbox('R-unknown')).toMatchObject({
      status: 'PENDING',
      last_error: expect.stringMatching(/UNKNOWN_RESERVE/) as unknown,
    });
  });

  it('a settlement of a cancelled bet is discarded with its reason', async () => {
    const { p, r } = await setup();
    await cancel(db.pool, { reserveId: r, playerId: p });
    await settle(db.pool, won(p, r));
    expect(await processSettlement(db.pool, r)).toMatchObject({ status: 'DISCARDED' });
    expect(await getBalance(db.pool, p)).toEqual({ available: 10_000n, reserved: 0n });
  });

  it('a payout above the accepted potential payout is never paid', async () => {
    const { p, r } = await setup();
    await settle(db.pool, won(p, r, '999.00'));
    expect(await processSettlement(db.pool, r)).toMatchObject({ status: 'FAILED' });
    expect(await inbox(r)).toMatchObject({
      last_error: expect.stringMatching(/PAYOUT_EXCEEDS_POTENTIAL/) as unknown,
    });
    expect(await getBalance(db.pool, p)).toEqual({ available: 8_000n, reserved: 0n });
    expect(await verifyLedger(db.pool)).toEqual({ ok: true, violations: [] });
  });
});
