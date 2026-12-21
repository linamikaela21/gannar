import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_RISK_CONFIG, type ReserveRequest, type RiskConfig } from '@gannar/core';
import { createTestDb, type TestDb } from '../testing';
import { createPlayer, getBalance } from '../players';
import { reserve } from './reserve';
import { cancel } from './cancel';
import { verifyLedger } from './verify';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb(60);
});
afterAll(async () => {
  await db.close();
});

/** Appends a config version (the operator API arrives in C9). */
async function setConfig(patch: (c: RiskConfig) => RiskConfig): Promise<void> {
  await db.pool.query(
    `INSERT INTO risk_config_versions (version, config, changed_by, reason)
     SELECT COALESCE(MAX(version), 0) + 1, $1, 'test', 'test' FROM risk_config_versions`,
    [JSON.stringify(patch(structuredClone(DEFAULT_RISK_CONFIG)))],
  );
}

let seq = 0;
async function players(n: number, balance = 100_000n): Promise<string[]> {
  const ids = Array.from({ length: n }, () => `P-${String(++seq)}`);
  for (const id of ids)
    await createPlayer(db.pool, { id, currency: 'USD', initialBalance: balance });
  return ids;
}

async function player(balance = 100_000n): Promise<string> {
  const [id] = await players(1, balance);
  if (!id) throw new Error('no player created');
  return id;
}

let rseq = 0;
function bet(
  playerId: string,
  selections: ReserveRequest['selections'] = [
    { eventId: 'E-big', market: 'Ganador', odds: '2.50', isLive: false },
  ],
  stake = '20.00',
): ReserveRequest {
  const payout = selections.reduce((acc, s) => acc * Number(s.odds), Number(stake)).toFixed(2);
  return {
    reserveId: `R-${String(++rseq)}`,
    playerId,
    currency: 'USD',
    stake,
    potentialPayout: payout,
    selections,
  };
}

async function used(scope: string, key: string): Promise<string> {
  const { rows } = await db.pool.query<{ total: string }>(
    `SELECT COALESCE(SUM(used), 0)::numeric(18,2) AS total FROM exposure_shards
      WHERE scope = $1 AND scope_key = $2`,
    [scope, key],
  );
  return rows[0]?.total ?? '0.00';
}

describe('event, market and global limits (sharded, atomic)', () => {
  it('500 concurrent bets on one event never exceed the event limit and never deadlock', async () => {
    // liability per bet = 50 - 20 = 30.00; limit 3000.00 -> at most 100 bets
    await setConfig((c) => ({ ...c, limits: { ...c.limits, eventLiability: '3000.00' } }));
    const ids = await players(500);
    // A 503 EXPOSURE_BUSY is the documented transient answer under contention (ADR-6):
    // nothing is stored, so the bet is retried with the same reserveId, as the provider would.
    const reserveRetrying = async (req: ReserveRequest) => {
      for (;;) {
        const r = await reserve(db.pool, req);
        if (r.httpStatus !== 503) return r;
      }
    };
    const results = await Promise.all(ids.map((p) => reserveRetrying(bet(p))));

    expect(results.every((r) => r.httpStatus === 200)).toBe(true); // no 500s / deadlocks
    const accepted = results.filter((r) => r.body.status === 'ACCEPTED').length;
    const rejected = results.filter((r) => r.body.reasonCode === 'EVENT_LIABILITY').length;
    expect(accepted + rejected).toBe(500);
    // exact: the slow path pools the free room of every shard, so no bet is lost to fragmentation
    expect(accepted).toBe(100);
    expect(Number(await used('event', 'E-big'))).toBeLessThanOrEqual(3000);
    expect(await verifyLedger(db.pool)).toEqual({ ok: true, violations: [] });
  });

  it('enforces the market limit', async () => {
    await setConfig((c) => ({ ...c, limits: { ...c.limits, marketLiability: '60.00' } }));
    const a = await player();
    const b = await player();
    const c2 = await player();
    const sel = [{ eventId: 'E-m', market: 'Goles', odds: '2.50', isLive: false }];
    expect((await reserve(db.pool, bet(a, sel))).body.status).toBe('ACCEPTED');
    expect((await reserve(db.pool, bet(b, sel))).body.status).toBe('ACCEPTED');
    expect((await reserve(db.pool, bet(c2, sel))).body).toMatchObject({
      status: 'REJECTED',
      reasonCode: 'MARKET_LIABILITY',
    });
    expect(await getBalance(db.pool, c2)).toEqual({ available: 100_000n, reserved: 0n });
  });

  it('lowering a limit below the current exposure stops new bets on that scope', async () => {
    await setConfig((c) => c);
    const ids = await players(10);
    const sel = [{ eventId: 'E-low', market: 'M', odds: '2.50', isLive: false }];
    for (const p of ids) await reserve(db.pool, bet(p, sel)); // 10 x 30 = 300 on E-low
    await setConfig((c) => ({ ...c, limits: { ...c.limits, eventLiability: '200.00' } }));
    const late = await player();
    expect((await reserve(db.pool, bet(late, sel))).body).toMatchObject({
      reasonCode: 'EVENT_LIABILITY',
    });
    expect(await used('event', 'E-low')).toBe('300.00');
    await setConfig((c) => c);
  });

  it('enforces the global house limit', async () => {
    const current = Number(await used('global', 'house'));
    await setConfig((c) => ({
      ...c,
      limits: { ...c.limits, globalLiability: (current + 240).toFixed(2) }, // 8 shards x 30
    }));
    const ids = await players(12);
    const results = await Promise.all(
      ids.map((p) =>
        reserve(db.pool, bet(p, [{ eventId: 'E-g', market: 'M', odds: '2.50', isLive: false }])),
      ),
    );
    const codes = results.map((r) => r.body.reasonCode).filter(Boolean);
    expect(codes.length).toBeGreaterThanOrEqual(4); // 12 x 30 = 360 > 240
    expect(codes.every((c) => c === 'GLOBAL_LIABILITY')).toBe(true);
    expect(Number(await used('global', 'house'))).toBeLessThanOrEqual(current + 240);
  });

  it('a combo bet claims every event and market, and cancel releases all of them', async () => {
    await setConfig((c) => c);
    const p = await player();
    const r = bet(p, [
      { eventId: 'E-c1', market: 'Ganador', odds: '2.00', isLive: false },
      { eventId: 'E-c2', market: 'Goles', odds: '3.00', isLive: true },
    ]);
    expect((await reserve(db.pool, r)).body.status).toBe('ACCEPTED');
    // liability = 120 - 20 = 100, charged in full to each event and market
    expect(await used('event', 'E-c1')).toBe('100.00');
    expect(await used('event', 'E-c2')).toBe('100.00');
    expect(await used('market', 'E-c1|Ganador')).toBe('100.00');
    await cancel(db.pool, { reserveId: r.reserveId, playerId: p });
    expect(await used('event', 'E-c1')).toBe('0.00');
    expect(await used('market', 'E-c2|Goles')).toBe('0.00');
  });
});

describe('risk engine inside reserve', () => {
  it('a hard limit rejects with level, score and an intact balance', async () => {
    await setConfig((c) => c);
    const p = await player(1_000_000n);
    const res = await reserve(db.pool, bet(p, undefined, '6000.00'));
    expect(res.body).toMatchObject({ status: 'REJECTED', reasonCode: 'STAKE_ABOVE_MAX' });
    const risk = res.body.risk as { level: unknown; score: unknown };
    expect(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).toContain(risk.level);
    expect(typeof risk.score).toBe('number');
    expect(await getBalance(db.pool, p)).toEqual({ available: 1_000_000n, reserved: 0n });
  });

  it('a level with factor 0 is blocked explicitly', async () => {
    await setConfig((c) => ({ ...c, levelFactorsBps: { ...c.levelFactorsBps, LOW: 0 } }));
    const p = await player();
    const res = await reserve(db.pool, bet(p));
    expect(res.body).toMatchObject({ status: 'REJECTED', reasonCode: 'RISK_LEVEL_BLOCKED' });
    await setConfig((c) => c);
  });

  it('every analysed request updates the player counters, accepted or not', async () => {
    const p = await player(3_000n); // 30.00: one bet fits, the second does not
    await reserve(db.pool, bet(p));
    await reserve(db.pool, bet(p));
    const { rows } = await db.pool.query<{
      requests_analyzed: string;
      accepted_count: string;
      rejected_count: string;
      window_count: number;
      last_level: string | null;
    }>(
      `SELECT requests_analyzed, accepted_count, rejected_count, window_count, last_level
         FROM players WHERE id = $1`,
      [p],
    );
    expect(rows[0]).toMatchObject({
      requests_analyzed: '2',
      accepted_count: '1',
      rejected_count: '1',
      window_count: 2,
      last_level: 'LOW',
    });
  });
});
