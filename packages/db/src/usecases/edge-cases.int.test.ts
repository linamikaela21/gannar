import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_RISK_CONFIG, type ReserveRequest, type RiskConfig } from '@gannar/core';
import { createTestDb, type TestDb } from '../testing';
import { createPlayer, getBalance } from '../players';
import { publishRiskConfig } from '../config';
import { expireReservations } from '../jobs';
import { reserve } from './reserve';
import { debit } from './debit';
import { cancel } from './cancel';
import { processSettlement, settle } from './settle';
import { verifyLedger } from './verify';

/**
 * Border cases of the approval conditions: no double charge, no negative balance and no risk
 * rule broken, one test per rule, at the exact limit and one cent past it.
 */
let db: TestDb;
beforeAll(async () => {
  db = await createTestDb(60);
});
afterAll(async () => {
  await db.close();
});

async function setConfig(patch: (c: RiskConfig) => RiskConfig): Promise<void> {
  const res = await publishRiskConfig(db.pool, {
    config: patch(structuredClone(DEFAULT_RISK_CONFIG)),
    changedBy: 'audit',
    reason: 'edge case',
  });
  if (!res.ok) throw new Error(res.errors.join('; '));
}

let seq = 0;
async function newPlayer(balance = 1_000_000n): Promise<string> {
  const id = `P-${String(++seq)}`;
  await createPlayer(db.pool, { id, currency: 'USD', initialBalance: balance });
  return id;
}

let rseq = 0;
function bet(
  playerId: string,
  opts: {
    stake?: string;
    payout?: string;
    odds?: string;
    eventId?: string;
    market?: string;
    isLive?: boolean;
  } = {},
): ReserveRequest {
  const stake = opts.stake ?? '20.00';
  const odds = opts.odds ?? '2.50';
  return {
    reserveId: `R-${String(++rseq)}`,
    playerId,
    currency: 'USD',
    stake,
    potentialPayout:
      opts.payout ?? ((Math.round(Number(stake) * 100) * Number(odds)) / 100).toFixed(2),
    selections: [
      {
        eventId: opts.eventId ?? 'E-edge',
        market: opts.market ?? 'Ganador',
        odds,
        isLive: opts.isLive ?? false,
      },
    ],
  };
}

async function kinds(reserveId: string): Promise<string[]> {
  const { rows } = await db.pool.query<{ kind: string }>(
    'SELECT kind FROM ledger_entries WHERE reserve_id = $1 ORDER BY id',
    [reserveId],
  );
  return rows.map((r) => r.kind);
}

async function betStatus(reserveId: string): Promise<string | undefined> {
  const { rows } = await db.pool.query<{ status: string }>(
    'SELECT status FROM bets WHERE reserve_id = $1',
    [reserveId],
  );
  return rows[0]?.status;
}

async function makeDue(reserveId: string): Promise<void> {
  await db.pool.query(
    `UPDATE bets SET expires_at = now() - interval '1 second' WHERE reserve_id = $1`,
    [reserveId],
  );
}

async function openLiability(playerId: string): Promise<string> {
  const { rows } = await db.pool.query<{ open_liability: string }>(
    'SELECT open_liability FROM players WHERE id = $1',
    [playerId],
  );
  return rows[0]?.open_liability ?? '';
}

async function used(scope: string, key: string): Promise<string> {
  const { rows } = await db.pool.query<{ total: string }>(
    `SELECT COALESCE(SUM(used), 0)::numeric(18,2) AS total FROM exposure_shards
      WHERE scope = $1 AND scope_key = $2`,
    [scope, key],
  );
  return rows[0]?.total ?? '0.00';
}

describe('balance: never negative, at the exact edge', () => {
  it('a stake equal to the whole balance is accepted and leaves exactly 0', async () => {
    const p = await newPlayer(2_000n);
    const r = bet(p, { stake: '20.00' });
    expect((await reserve(db.pool, r)).body.status).toBe('ACCEPTED');
    expect(await getBalance(db.pool, p)).toEqual({ available: 0n, reserved: 2_000n });
    expect((await reserve(db.pool, bet(p, { stake: '1.00' }))).body).toMatchObject({
      status: 'REJECTED',
      reasonCode: 'INSUFFICIENT_FUNDS',
    });
  });

  it('a stake one cent above the balance is rejected and moves nothing', async () => {
    const p = await newPlayer(1_999n);
    expect((await reserve(db.pool, bet(p, { stake: '20.00' }))).body).toMatchObject({
      status: 'REJECTED',
      reasonCode: 'INSUFFICIENT_FUNDS',
    });
    expect(await getBalance(db.pool, p)).toEqual({ available: 1_999n, reserved: 0n });
  });
});

describe('double charge / double payout: operations racing on the same reserve', () => {
  it('debit, cancel, settle, expiry and processing all at once: one coherent outcome per bet', async () => {
    const p = await newPlayer(1_000_000n);
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) {
      const r = bet(p, { stake: '10.00', odds: '3.00', eventId: `E-race-${String(i)}` });
      expect((await reserve(db.pool, r)).body.status).toBe('ACCEPTED');
      ids.push(r.reserveId);
      await makeDue(r.reserveId);
    }
    const won = (r: string) => ({ reserveId: r, playerId: p, result: 'WON', payout: '30.00' });

    await Promise.all(
      ids.flatMap((r, i) => {
        const ops: (() => Promise<unknown>)[] = [
          () => debit(db.pool, { reserveId: r, playerId: p, amount: '10.00' }),
          () => debit(db.pool, { reserveId: r, playerId: p, amount: '10.00' }),
          () => settle(db.pool, won(r)),
          () => processSettlement(db.pool, r),
          () => processSettlement(db.pool, r),
        ];
        if (i % 3 === 0) ops.push(() => cancel(db.pool, { reserveId: r, playerId: p }));
        ops.push(() => expireReservations(db.pool, { limit: 50 }));
        return ops.map((op) => op());
      }),
    );
    for (const r of ids) await processSettlement(db.pool, r);

    for (const r of ids) {
      const k = await kinds(r);
      // The only legal money histories of a bet.
      expect(['RESERVE,RESERVE_RELEASE', 'RESERVE,DEBIT,REFUND', 'RESERVE,DEBIT,PAYOUT']).toContain(
        k.join(','),
      );
      expect(await betStatus(r)).toBe(k.includes('PAYOUT') ? 'SETTLED_WON' : 'CANCELLED');
    }
    expect(await openLiability(p)).toBe('0.00');
    expect(await verifyLedger(db.pool)).toEqual({ ok: true, violations: [] });
  });

  it('a payout exactly equal to the accepted potential payout is paid, one cent more is not', async () => {
    const p = await newPlayer(10_000n);
    const ok = bet(p, { stake: '20.00', odds: '2.50' });
    const over = bet(p, { stake: '20.00', odds: '2.50' });
    for (const r of [ok, over]) {
      await reserve(db.pool, r);
      await debit(db.pool, { reserveId: r.reserveId, playerId: p, amount: '20.00' });
    }
    await settle(db.pool, { reserveId: ok.reserveId, playerId: p, result: 'WON', payout: '50.00' });
    await settle(db.pool, {
      reserveId: over.reserveId,
      playerId: p,
      result: 'WON',
      payout: '50.01',
    });
    expect(await processSettlement(db.pool, ok.reserveId)).toEqual({ status: 'DONE' });
    expect(await processSettlement(db.pool, over.reserveId)).toMatchObject({ status: 'FAILED' });
    // 100.00 - 2 x 20.00 + 50.00
    expect(await getBalance(db.pool, p)).toEqual({ available: 11_000n, reserved: 0n });
    expect(await verifyLedger(db.pool)).toEqual({ ok: true, violations: [] });
  });

  it('a settled bet cannot be cancelled afterwards (no refund on top of a payout)', async () => {
    const p = await newPlayer(10_000n);
    const r = bet(p);
    await reserve(db.pool, r);
    await debit(db.pool, { reserveId: r.reserveId, playerId: p, amount: '20.00' });
    await settle(db.pool, { reserveId: r.reserveId, playerId: p, result: 'WON', payout: '50.00' });
    await processSettlement(db.pool, r.reserveId);
    const c = await cancel(db.pool, { reserveId: r.reserveId, playerId: p });
    expect(c).toMatchObject({ httpStatus: 409, body: { error: 'INVALID_TRANSITION' } });
    expect(await kinds(r.reserveId)).toEqual(['RESERVE', 'DEBIT', 'PAYOUT']);
  });

  it('a rejected reserve never moves money: debit, cancel and settle are all refused', async () => {
    const p = await newPlayer(500n);
    const r = bet(p, { stake: '20.00' }); // insufficient funds
    expect((await reserve(db.pool, r)).body.status).toBe('REJECTED');
    expect(
      (await debit(db.pool, { reserveId: r.reserveId, playerId: p, amount: '20.00' })).httpStatus,
    ).toBe(409);
    expect((await cancel(db.pool, { reserveId: r.reserveId, playerId: p })).httpStatus).toBe(409);
    await settle(db.pool, { reserveId: r.reserveId, playerId: p, result: 'WON', payout: '50.00' });
    expect(await processSettlement(db.pool, r.reserveId)).toMatchObject({ status: 'DISCARDED' });
    expect(await kinds(r.reserveId)).toEqual([]);
    expect(await getBalance(db.pool, p)).toEqual({ available: 500n, reserved: 0n });
  });
});

describe('expiry', () => {
  it('a debit after the reserve expired is refused and the stake stays returned', async () => {
    const p = await newPlayer(10_000n);
    const r = bet(p);
    await reserve(db.pool, r);
    await makeDue(r.reserveId);
    expect(await expireReservations(db.pool, { limit: 100 })).toBeGreaterThanOrEqual(1);
    const d = await debit(db.pool, { reserveId: r.reserveId, playerId: p, amount: '20.00' });
    expect(d).toMatchObject({ httpStatus: 409, body: { error: 'INVALID_TRANSITION' } });
    expect(await getBalance(db.pool, p)).toEqual({ available: 10_000n, reserved: 0n });
    expect(await kinds(r.reserveId)).toEqual(['RESERVE', 'RESERVE_RELEASE']);
  });

  it('a result waiting for its debit is discarded when the reserve expires, never paid', async () => {
    const p = await newPlayer(10_000n);
    const r = bet(p);
    await reserve(db.pool, r);
    await settle(db.pool, { reserveId: r.reserveId, playerId: p, result: 'WON', payout: '50.00' });
    expect(await processSettlement(db.pool, r.reserveId)).toMatchObject({
      status: 'WAITING_DEBIT',
    });
    await makeDue(r.reserveId);
    await expireReservations(db.pool, { limit: 100 });
    expect(await processSettlement(db.pool, r.reserveId)).toMatchObject({ status: 'DISCARDED' });
    expect(await getBalance(db.pool, p)).toEqual({ available: 10_000n, reserved: 0n });
    expect(await kinds(r.reserveId)).toEqual(['RESERVE', 'RESERVE_RELEASE']);
  });
});

describe('a malformed debit does not burn the debit of its reserve', () => {
  it('wrong amount and wrong player are refused, then the right debit charges once', async () => {
    const p = await newPlayer(10_000n);
    const other = await newPlayer(10_000n);
    const r = bet(p);
    await reserve(db.pool, r);

    const wrongAmount = await debit(db.pool, {
      reserveId: r.reserveId,
      playerId: p,
      amount: '20.01',
    });
    expect(wrongAmount).toMatchObject({ httpStatus: 409, body: { error: 'AMOUNT_MISMATCH' } });
    const wrongPlayer = await debit(db.pool, {
      reserveId: r.reserveId,
      playerId: other,
      amount: '20.00',
    });
    expect(wrongPlayer).toMatchObject({ httpStatus: 409, body: { error: 'PLAYER_MISMATCH' } });

    const right = await debit(db.pool, { reserveId: r.reserveId, playerId: p, amount: '20.00' });
    expect(right).toMatchObject({ httpStatus: 200, body: { status: 'DEBITED' } });
    const again = await debit(db.pool, { reserveId: r.reserveId, playerId: p, amount: '20.00' });
    expect(again).toMatchObject({ httpStatus: 200, replayed: true });
    expect(await kinds(r.reserveId)).toEqual(['RESERVE', 'DEBIT']);
    expect(await getBalance(db.pool, other)).toEqual({ available: 10_000n, reserved: 0n });
  });
});

describe('cancel naming a player that does not exist', () => {
  it('never reports an open bet as cancelled, and the real cancel still refunds it', async () => {
    const p = await newPlayer(10_000n);
    const r = bet(p);
    await reserve(db.pool, r);
    await debit(db.pool, { reserveId: r.reserveId, playerId: p, amount: '20.00' });

    const ghost = await cancel(db.pool, { reserveId: r.reserveId, playerId: 'P-ghost' });
    expect(ghost).toMatchObject({ httpStatus: 409, body: { error: 'PLAYER_MISMATCH' } });
    expect(await betStatus(r.reserveId)).toBe('DEBITED');

    const real = await cancel(db.pool, { reserveId: r.reserveId, playerId: p });
    expect(real).toMatchObject({ httpStatus: 200, body: { status: 'CANCELLED' } });
    expect(await kinds(r.reserveId)).toEqual(['RESERVE', 'DEBIT', 'REFUND']);
    expect(await getBalance(db.pool, p)).toEqual({ available: 10_000n, reserved: 0n });
  });
});

describe('risk rules at the exact limit (inside reserve, against Postgres)', () => {
  it('player liability: concurrent bets of one player stop exactly at the limit', async () => {
    await setConfig((c) => ({
      ...c,
      limits: { ...c.limits, playerLiability: '90.00' },
      levelFactorsBps: { LOW: 10_000, MEDIUM: 10_000, HIGH: 10_000, CRITICAL: 10_000 },
    }));
    const p = await newPlayer(1_000_000n);
    const results = await Promise.all(
      Array.from(
        { length: 20 },
        (_, i) => reserve(db.pool, bet(p, { eventId: `E-pl-${String(i)}` })), // liability 30.00 each
      ),
    );
    const accepted = results.filter((r) => r.body.status === 'ACCEPTED');
    expect(accepted).toHaveLength(3); // 3 x 30.00 = 90.00, exactly the limit
    expect(results.filter((r) => r.body.reasonCode === 'PLAYER_LIABILITY')).toHaveLength(17);
    expect(await openLiability(p)).toBe('90.00');
    await setConfig((c) => c);
  });

  it('event liability: the bet that lands exactly on the limit is accepted, 0.02 more is not', async () => {
    await setConfig((c) => ({ ...c, limits: { ...c.limits, eventLiability: '90.00' } }));
    const sel = { eventId: 'E-exact', market: 'Ganador' };
    for (let i = 0; i < 3; i++) {
      const res = await reserve(db.pool, bet(await newPlayer(), sel));
      expect(res.body.status).toBe('ACCEPTED');
    }
    expect(await used('event', 'E-exact')).toBe('90.00');
    const tiny = bet(await newPlayer(), { ...sel, stake: '1.00', odds: '1.02' }); // liability 0.02
    expect((await reserve(db.pool, tiny)).body).toMatchObject({
      status: 'REJECTED',
      reasonCode: 'EVENT_LIABILITY',
    });
    expect(await used('event', 'E-exact')).toBe('90.00');
    await setConfig((c) => c);
  });

  it('market liability: exact limit accepted, one more bet rejected', async () => {
    await setConfig((c) => ({ ...c, limits: { ...c.limits, marketLiability: '60.00' } }));
    const sel = { eventId: 'E-mk', market: 'Goles' };
    expect((await reserve(db.pool, bet(await newPlayer(), sel))).body.status).toBe('ACCEPTED');
    expect((await reserve(db.pool, bet(await newPlayer(), sel))).body.status).toBe('ACCEPTED');
    expect(
      (await reserve(db.pool, bet(await newPlayer(), { ...sel, stake: '1.00', odds: '1.02' })))
        .body,
    ).toMatchObject({
      reasonCode: 'MARKET_LIABILITY',
    });
    // Another market of the same event still has room.
    expect(
      (await reserve(db.pool, bet(await newPlayer(), { eventId: 'E-mk', market: 'Corners' }))).body
        .status,
    ).toBe('ACCEPTED');
    await setConfig((c) => c);
  });

  it('live bets: the live factor halves the caps inside reserve; 0 rejects with LIVE_BLOCKED', async () => {
    await setConfig((c) => c);
    // 3000.00 is within maxStake 5000.00 pre-match, above 2500.00 live (5000 x 50 %).
    const pre = await reserve(db.pool, bet(await newPlayer(), { stake: '3000.00', odds: '2.00' }));
    expect(pre.body.status).toBe('ACCEPTED');
    const live = await reserve(
      db.pool,
      bet(await newPlayer(), { stake: '3000.00', odds: '2.00', isLive: true, eventId: 'E-l2' }),
    );
    expect(live.body).toMatchObject({ status: 'REJECTED', reasonCode: 'STAKE_ABOVE_MAX' });

    await setConfig((c) => ({ ...c, liveFactorBps: 0 }));
    const p = await newPlayer(10_000n);
    const blocked = await reserve(db.pool, bet(p, { isLive: true, eventId: 'E-l3' }));
    expect(blocked.body).toMatchObject({ status: 'REJECTED', reasonCode: 'LIVE_BLOCKED' });
    expect(await getBalance(db.pool, p)).toEqual({ available: 10_000n, reserved: 0n });
    // Pre-match bets are unaffected by a live factor of 0.
    expect((await reserve(db.pool, bet(p, { eventId: 'E-l3' }))).body.status).toBe('ACCEPTED');
    await setConfig((c) => c);
  });

  it('payout check tolerates one cent of rounding per selection and no more', async () => {
    const p = await newPlayer();
    // 10.00 x 2.55 = 25.50
    const within = await reserve(
      db.pool,
      bet(p, { stake: '10.00', odds: '2.55', payout: '25.51' }),
    );
    expect(within.body.status).toBe('ACCEPTED');
    const beyond = await reserve(
      db.pool,
      bet(p, { stake: '10.00', odds: '2.55', payout: '25.52' }),
    );
    expect(beyond.body).toMatchObject({ status: 'REJECTED', reasonCode: 'PAYOUT_MISMATCH' });
  });

  it('leaves the ledger consistent after every edge case above', async () => {
    expect(await verifyLedger(db.pool)).toEqual({ ok: true, violations: [] });
  });
});
