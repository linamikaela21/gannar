import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ReserveRequest } from '@gannar/core';
import { createTestDb, type TestDb } from './testing';
import { createPlayer, getBalance } from './players';
import { claimSettlements, expireReservations, runWorkerTick } from './jobs';
import { reserve } from './usecases/reserve';
import { debit } from './usecases/debit';
import { processSettlement, settle } from './usecases/settle';
import { verifyLedger } from './usecases/verify';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb(40);
});
afterAll(async () => {
  await db.close();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tick = { batch: 100, leaseSec: 30, concurrency: 10 };

let seq = 0;
async function betFor(opts: { debit?: boolean } = {}): Promise<{ p: string; r: string }> {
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
    selections: [{ eventId: `E-${n}`, market: 'M', odds: '2.50', isLive: false }],
  };
  await reserve(db.pool, req);
  if (opts.debit !== false) await debit(db.pool, { reserveId: r, playerId: p, amount: '20.00' });
  return { p, r };
}

async function inboxStatus(r: string): Promise<string | undefined> {
  const { rows } = await db.pool.query<{ status: string }>(
    'SELECT status FROM settlement_inbox WHERE reserve_id = $1',
    [r],
  );
  return rows[0]?.status;
}

describe('settlement worker', () => {
  it('two workers claiming at the same time get disjoint batches', async () => {
    const bets = await Promise.all(Array.from({ length: 20 }, () => betFor()));
    for (const { p, r } of bets)
      await settle(db.pool, { reserveId: r, playerId: p, result: 'LOST' });
    const [a, b] = await Promise.all([
      claimSettlements(db.pool, 'A', { limit: 15, leaseSec: 30 }),
      claimSettlements(db.pool, 'B', { limit: 15, leaseSec: 30 }),
    ]);
    expect(a.length + b.length).toBe(20);
    expect(a.filter((x) => b.includes(x))).toEqual([]);
    for (const { r } of bets) await processSettlement(db.pool, r);
  });

  it('a crashed worker: its lease expires, another worker finishes, the zombie pays nothing', async () => {
    const { p, r } = await betFor();
    await settle(db.pool, { reserveId: r, playerId: p, result: 'WON', payout: '50.00' });

    const claimedByDead = await claimSettlements(db.pool, 'dead', { limit: 10, leaseSec: 1 });
    expect(claimedByDead).toContain(r); // ...and then the process dies without processing

    expect(await claimSettlements(db.pool, 'alive', { limit: 10, leaseSec: 30 })).not.toContain(r);
    await sleep(1_200); // lease expires
    const res = await runWorkerTick(db.pool, { owner: 'alive', ...tick });
    expect(res.done).toBeGreaterThanOrEqual(1);
    expect(await inboxStatus(r)).toBe('DONE');

    // the "dead" worker wakes up late and processes what it had claimed
    for (const id of claimedByDead) await processSettlement(db.pool, id);
    expect(await getBalance(db.pool, p)).toEqual({ available: 13_000n, reserved: 0n });
    expect(await verifyLedger(db.pool)).toEqual({ ok: true, violations: [] });
  });

  it('a result for a reserve that never arrives ends in FAILED (dead letter) after max attempts', async () => {
    await settle(db.pool, { reserveId: 'R-never', playerId: 'P-x', result: 'LOST' });
    await db.pool.query(
      `UPDATE settlement_inbox SET attempts = 19, next_attempt_at = now() WHERE reserve_id = 'R-never'`,
    );
    await runWorkerTick(db.pool, { owner: 'w', ...tick });
    expect(await inboxStatus('R-never')).toBe('FAILED');
  });
});

describe('reservation expiry', () => {
  it('releases funds and exposure of a reserve never debited nor cancelled', async () => {
    const { p, r } = await betFor({ debit: false });
    await settle(db.pool, { reserveId: r, playerId: p, result: 'WON', payout: '50.00' });
    await db.pool.query(
      `UPDATE bets SET expires_at = now() - interval '1 second' WHERE reserve_id = $1`,
      [r],
    );

    expect(await expireReservations(db.pool, { limit: 100 })).toBeGreaterThanOrEqual(1);
    expect(await getBalance(db.pool, p)).toEqual({ available: 10_000n, reserved: 0n });
    const late = await debit(db.pool, { reserveId: r, playerId: p, amount: '20.00' });
    expect(late.httpStatus).toBe(409);

    await runWorkerTick(db.pool, { owner: 'w', ...tick });
    expect(await inboxStatus(r)).toBe('DISCARDED');
    expect(await verifyLedger(db.pool)).toEqual({ ok: true, violations: [] });
  });

  it('expiry racing a debit: exactly one of them wins', async () => {
    const { p, r } = await betFor({ debit: false });
    await db.pool.query(
      `UPDATE bets SET expires_at = now() - interval '1 second' WHERE reserve_id = $1`,
      [r],
    );
    await Promise.all([
      expireReservations(db.pool, { limit: 100 }),
      debit(db.pool, { reserveId: r, playerId: p, amount: '20.00' }),
    ]);
    const { rows } = await db.pool.query<{ kind: string }>(
      `SELECT kind FROM ledger_entries WHERE reserve_id = $1 ORDER BY id`,
      [r],
    );
    expect([
      ['RESERVE', 'DEBIT'],
      ['RESERVE', 'RESERVE_RELEASE'],
    ]).toContainEqual(rows.map((x) => x.kind));
    expect(await verifyLedger(db.pool)).toEqual({ ok: true, violations: [] });
  });
});

describe('throughput', () => {
  it('processes 20,000 settlements within a minute, each paid exactly once', async () => {
    // Bulk seed 20,000 debited bets (consistent ledger) + their results in the inbox.
    const N = 20_000;
    await db.pool.query(`
      INSERT INTO players (id, currency, available, reserved)
      SELECT 'B-' || g, 'USD', 1000.00 - 20.00 * 20, 0 FROM generate_series(1, 1000) g;
      INSERT INTO ledger_entries (player_id, kind, amount, available_after, reserved_after, idempotency_key)
      SELECT 'B-' || g, 'DEPOSIT', 1000.00, 1000.00, 0, 'deposit:B-' || g FROM generate_series(1, 1000) g;
      INSERT INTO bets (reserve_id, player_id, currency, stake, potential_payout, liability, status, selections)
      SELECT 'BR-' || g, 'B-' || (1 + (g - 1) % 1000), 'USD', 20.00, 50.00, 0, 'DEBITED', '[]'
        FROM generate_series(1, ${String(N)}) g;
      INSERT INTO ledger_entries (player_id, reserve_id, kind, amount, available_after, reserved_after, idempotency_key)
      SELECT 'B-' || (1 + (g - 1) % 1000), 'BR-' || g, k.kind, 20.00, 0, 0, lower(k.kind) || ':BR-' || g
        FROM generate_series(1, ${String(N)}) g, (VALUES ('RESERVE'), ('DEBIT')) k(kind);
      INSERT INTO settlement_inbox (reserve_id, player_id, result, payout)
      SELECT 'BR-' || g, 'B-' || (1 + (g - 1) % 1000),
             CASE WHEN g % 2 = 0 THEN 'WON' ELSE 'LOST' END,
             CASE WHEN g % 2 = 0 THEN 50.00 ELSE 0 END
        FROM generate_series(1, ${String(N)}) g;
    `);

    const started = Date.now();
    let done = 0;
    while (done < N && Date.now() - started < 60_000) {
      const res = await runWorkerTick(db.pool, {
        owner: 'bulk',
        batch: 1000,
        leaseSec: 30,
        concurrency: 30,
      });
      done += res.done;
      if (res.claimed === 0) break;
    }
    const seconds = (Date.now() - started) / 1000;
    console.log(`20k settlements: ${seconds.toFixed(1)} s (${String(Math.round(N / seconds))}/s)`);

    expect(done).toBe(N);
    expect(seconds).toBeLessThan(60);
    const { rows } = await db.pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM ledger_entries WHERE kind = 'PAYOUT' AND reserve_id LIKE 'BR-%'`,
    );
    expect(rows[0]?.n).toBe(String(N / 2));
    expect(await verifyLedger(db.pool)).toEqual({ ok: true, violations: [] });
  }, 180_000);
});
