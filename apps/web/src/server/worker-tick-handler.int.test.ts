import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPlayer, debit, getBalance, reserve, settle } from '@gannar/db';
import { createTestDb, type TestDb } from '@gannar/db/testing';
import { handleWorkerTick, type WorkerTickDeps } from './worker-tick-handler';

const SECRET = 'tick-secret-0123456789abcdef';
let db: TestDb;
let deps: WorkerTickDeps;
const logs: Record<string, unknown>[] = [];

beforeAll(async () => {
  db = await createTestDb(10);
  deps = { pool: db.pool, secret: SECRET, log: (e) => logs.push(e), budgetMs: 5_000 };
});
afterAll(async () => {
  await db.close();
});

const call = (headers: Record<string, string> = {}, d: WorkerTickDeps = deps) =>
  handleWorkerTick(
    new Request('http://t/api/internal/worker/tick', { method: 'POST', headers }),
    d,
  );

let seq = 0;
async function settledBet(): Promise<string> {
  const n = ++seq;
  const p = `TP-${String(n)}`;
  const r = `TR-${String(n)}`;
  await createPlayer(db.pool, { id: p, currency: 'USD', initialBalance: 10_000n });
  await reserve(db.pool, {
    reserveId: r,
    playerId: p,
    currency: 'USD',
    stake: '20.00',
    potentialPayout: '50.00',
    selections: [{ eventId: `TE-${String(n)}`, market: 'M', odds: '2.50', isLive: false }],
  });
  await debit(db.pool, { reserveId: r, playerId: p, amount: '20.00' });
  await settle(db.pool, { reserveId: r, playerId: p, result: 'WON', payout: '50.00' });
  return p;
}

describe('worker tick endpoint', () => {
  it.each([
    ['no secret', {}],
    ['a wrong secret', { authorization: 'Bearer nope' }],
  ])('answers 401 with %s and processes nothing', async (_label, headers) => {
    const p = await settledBet();
    const res = await call(headers);
    expect(res.status).toBe(401);
    expect((await getBalance(db.pool, p)).available).toBe(8_000n);
  });

  it('fails closed when no secret is configured on the server', async () => {
    const res = await call({ authorization: `Bearer ${SECRET}` }, { ...deps, secret: undefined });
    expect(res.status).toBe(401);
  });

  it('with the secret drains pending settlements, pays once and reports totals', async () => {
    const players = [await settledBet(), await settledBet()];
    const res = await call({ authorization: `Bearer ${SECRET}` });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { done: number; ticks: number };
    expect(body.done).toBeGreaterThanOrEqual(2);
    expect(body.ticks).toBeGreaterThanOrEqual(1);
    for (const p of players) expect((await getBalance(db.pool, p)).available).toBe(13_000n);

    // A second (e.g. overlapping cron) call finds nothing left and pays nothing twice.
    const again = (await (await call({ 'x-worker-secret': SECRET })).json()) as { done: number };
    expect(again.done).toBe(0);
    for (const p of players) expect((await getBalance(db.pool, p)).available).toBe(13_000n);
    expect(logs.some((l) => l.msg === 'worker tick')).toBe(true);
  });
});
