import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { createTestDb, type TestDb } from './testing';
import { claimExposure, ensureShards, GLOBAL_KEY, type ExposureTarget } from './exposure';
import { createPlayer } from './players';
import { gateProviderOperation } from './player-gate';
import { reserve } from './usecases/reserve';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb(30);
});
afterAll(async () => {
  await db.close();
});

const SHARDS = 8;
const target: ExposureTarget = {
  scope: 'global',
  key: GLOBAL_KEY,
  limit: 8_000_00n,
  shards: SHARDS,
};
async function holdShard(shard: number): Promise<pg.PoolClient> {
  const c = await db.pool.connect();
  await c.query('BEGIN');
  await c.query(
    `UPDATE exposure_shards SET used = used + 1 WHERE scope = 'global' AND scope_key = $1 AND shard = $2`,
    [GLOBAL_KEY, shard],
  );
  return c;
}

async function claimInTx(preferred: number) {
  const c = await db.pool.connect();
  await c.query('BEGIN');
  const result = await claimExposure(c, [target], 10_00n, preferred);
  return { c, result };
}

describe('exposure claims under contention', () => {
  it('when every shard is briefly busy but has room, retries and takes one shard instead of locking all', async () => {
    await ensureShards(db.pool, [target]);
    const holders = await Promise.all(Array.from({ length: SHARDS }, (_, i) => holdShard(i)));
    // X finds every shard locked (none full). Only shard 5 frees up, a few ms later.
    const x = claimInTx(5);
    await new Promise((r) => setTimeout(r, 3));
    await holders[5]?.query('COMMIT');
    holders[5]?.release();
    // X must finish while shards 0-4 and 6-7 are STILL locked: it never waits for them.
    const xr = await x;
    expect(xr.result).toMatchObject({ ok: true, claims: [{ shard: 5 }] });
    for (const [i, h] of holders.entries()) {
      if (i === 5) continue;
      await h.query('COMMIT');
      h.release();
    }
    await xr.c.query('ROLLBACK');
    xr.c.release();
  });

  it('busy beyond the deadline reports busy (transient) instead of locking the whole scope', async () => {
    await ensureShards(db.pool, [target]);
    const holders = await Promise.all(Array.from({ length: SHARDS }, (_, i) => holdShard(i)));
    const c = await db.pool.connect();
    try {
      await c.query('BEGIN');
      const r = await claimExposure(c, [target], 10_00n, 0, { busyDeadlineMs: 150 });
      expect(r).toMatchObject({ ok: false, busy: true, scope: 'global' });
      await c.query('ROLLBACK');
    } finally {
      c.release();
      for (const h of holders) {
        await h.query('ROLLBACK');
        h.release();
      }
    }
  });

  it('when no shard has room, goes straight to the exact path and rejects at the limit', async () => {
    const full: ExposureTarget = { scope: 'event', key: 'E-FULL', limit: 80_00n, shards: SHARDS };
    await ensureShards(db.pool, [full]);
    await db.pool.query(
      `UPDATE exposure_shards SET used = 10.00 WHERE scope = 'event' AND scope_key = 'E-FULL'`,
    );
    const c = await db.pool.connect();
    try {
      await c.query('BEGIN');
      const started = performance.now();
      const r = await claimExposure(c, [full], 1_00n, 0);
      expect(r.ok).toBe(false);
      expect(performance.now() - started).toBeLessThan(25); // no busy retries for a full scope
      await c.query('ROLLBACK');
    } finally {
      c.release();
    }
  });
});

describe('shards per scope', () => {
  it('reserve spreads the global scope over globalExposureShards and events/markets over exposureShards', async () => {
    const fresh = await createTestDb(4);
    try {
      await createPlayer(fresh.pool, { id: 'S-1', currency: 'USD', initialBalance: 1_000n });
      const r = await reserve(fresh.pool, {
        reserveId: 'S-R1',
        playerId: 'S-1',
        currency: 'USD',
        stake: '1.00',
        potentialPayout: '2.00',
        selections: [{ eventId: 'E-S', market: 'M', odds: '2.00', isLive: false }],
      });
      expect(r.body.status).toBe('ACCEPTED');
      const { rows } = await fresh.pool.query<{ scope: string; n: number }>(
        `SELECT scope, count(*)::int AS n FROM exposure_shards GROUP BY 1 ORDER BY 1`,
      );
      expect(rows).toEqual([
        { scope: 'event', n: 8 },
        { scope: 'global', n: 64 },
        { scope: 'market', n: 8 },
      ]);
    } finally {
      await fresh.close();
    }
  });

  it('caps each global shard at limit / its own shard count', async () => {
    const g: ExposureTarget = { scope: 'global', key: 'G-CAP', limit: 64_00n, shards: 64 };
    await ensureShards(db.pool, [g]);
    const c = await db.pool.connect();
    try {
      await c.query('BEGIN');
      // Cap per shard is 1.00: 1.50 cannot land on one shard, so it is split exactly.
      const r = await claimExposure(c, [g], 1_50n, 0);
      expect(r).toMatchObject({ ok: true });
      expect(r.ok && r.claims.map((x) => x.amount)).toEqual(['1.00', '0.50']);
      await c.query('ROLLBACK');
    } finally {
      c.release();
    }
  });
});

describe('scope at its limit', () => {
  it('rejects without waiting for the scope locks when the total clearly does not fit', async () => {
    const full: ExposureTarget = { scope: 'market', key: 'E-LIM|M', limit: 80_00n, shards: SHARDS };
    await ensureShards(db.pool, [full]);
    await db.pool.query(
      `UPDATE exposure_shards SET used = 9.90 WHERE scope = 'market' AND scope_key = 'E-LIM|M'`,
    );
    // Another bet is in flight on shard 3 of this market (holds its lock).
    const holder = await db.pool.connect();
    await holder.query('BEGIN');
    await holder.query(
      `UPDATE exposure_shards SET used = used WHERE scope = 'market' AND scope_key = 'E-LIM|M' AND shard = 3`,
    );
    const c = await db.pool.connect();
    try {
      await c.query('BEGIN');
      const started = performance.now();
      const r = await claimExposure(c, [full], 5_00n, 0); // 79.20 + 5.00 > 80.00
      expect(r).toMatchObject({ ok: false, scope: 'market' });
      expect(performance.now() - started).toBeLessThan(200); // did not queue behind shard 3
      await c.query('ROLLBACK');
    } finally {
      c.release();
      await holder.query('ROLLBACK');
      holder.release();
    }
  });
});

describe('hot player', () => {
  it('requests queued behind one busy wallet do not starve the pool for other players', async () => {
    const small = await createTestDb(4);
    try {
      for (const id of ['HOT', 'OTHER'])
        await createPlayer(small.pool, { id, currency: 'USD', initialBalance: 100_000n });
      const body = (reserveId: string, playerId: string) => ({
        reserveId,
        playerId,
        currency: 'USD',
        stake: '1.00',
        potentialPayout: '2.00',
        selections: [{ eventId: 'E-1', market: 'M', odds: '2.00', isLive: false }],
      });
      // Warm up the shard rows so they are not created inside the measured requests.
      await reserve(small.pool, body('warm', 'OTHER'));

      // Something slow holds the hot wallet (e.g. a long settlement) for 1.5 s.
      const blocker = await small.pool.connect();
      await blocker.query('BEGIN');
      await blocker.query(`SELECT 1 FROM players WHERE id = 'HOT' FOR UPDATE`);

      const hot = Array.from({ length: 10 }, (_, i) =>
        gateProviderOperation('HOT', () => reserve(small.pool, body(`H-${String(i)}`, 'HOT'))),
      );
      await new Promise((r) => setTimeout(r, 200));
      const started = performance.now();
      const other = await gateProviderOperation('OTHER', () =>
        reserve(small.pool, body('O-1', 'OTHER')),
      );
      const otherMs = performance.now() - started;

      setTimeout(() => {
        void blocker.query('COMMIT').then(() => {
          blocker.release();
        });
      }, 1_500);
      const results = await Promise.all(hot);

      expect(other.body.status).toBe('ACCEPTED');
      expect(otherMs).toBeLessThan(1_000);
      expect(results.every((r) => r.body.status === 'ACCEPTED')).toBe(true);
    } finally {
      await small.close();
    }
  });
});

describe('player backpressure', () => {
  it('a burst beyond the per-player queue gets 429 PLAYER_BUSY, moves no money and can be retried', async () => {
    await createPlayer(db.pool, { id: 'BURST', currency: 'USD', initialBalance: 100_000n });
    const body = (i: number) => ({
      reserveId: `B-${String(i)}`,
      playerId: 'BURST',
      currency: 'USD',
      stake: '1.00',
      potentialPayout: '2.00',
      selections: [{ eventId: 'E-B', market: 'M', odds: '2.00', isLive: false }],
    });
    const results = await Promise.all(
      Array.from({ length: 60 }, (_, i) =>
        gateProviderOperation('BURST', () => reserve(db.pool, body(i))),
      ),
    );
    const busy = results.filter((r) => r.httpStatus === 429);
    const decided = results.filter((r) => r.httpStatus === 200);
    expect(busy.length).toBeGreaterThan(0);
    expect(busy[0]?.body).toMatchObject({ error: 'PLAYER_BUSY' });
    expect(decided.length + busy.length).toBe(60);

    const accepted = decided.filter((r) => r.body.status === 'ACCEPTED').length;
    const { rows } = await db.pool.query<{ available: string }>(
      `SELECT available FROM players WHERE id = 'BURST'`,
    );
    expect(rows[0]?.available).toBe((1000 - accepted).toFixed(2));

    // Nothing was recorded for the busy ones: the retry is a first attempt, not a replay.
    const firstBusy = results.findIndex((r) => r.httpStatus === 429);
    const retry = await reserve(db.pool, body(firstBusy));
    expect(retry.httpStatus).toBe(200);
    expect(retry.replayed).toBe(false);
  });
});
