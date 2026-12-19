import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_RISK_CONFIG, type RiskConfig } from '@gannar/core';
import { createTestDb, type TestDb } from './testing';
import { createPlayer, getBalance } from './players';
import { listConfigHistory, loadCurrentConfig, publishRiskConfig } from './config';
import { reserve } from './usecases/reserve';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb(30);
});
afterAll(async () => {
  await db.close();
});

function withStake(maxStake: string): RiskConfig {
  const c = structuredClone(DEFAULT_RISK_CONFIG);
  c.limits.maxStake = maxStake;
  return c;
}

describe('versioned risk configuration', () => {
  it('publishes a new version that the very next reserve applies (no deploy, no cache delay)', async () => {
    await createPlayer(db.pool, { id: 'P-1', currency: 'USD', initialBalance: 100_000n });
    const pub = await publishRiskConfig(db.pool, {
      config: withStake('10.00'),
      changedBy: 'operator@test',
      reason: 'Lower max stake for the final',
    });
    expect(pub).toMatchObject({ ok: true, version: 2 });
    expect((await loadCurrentConfig(db.pool)).version).toBe(2);

    const res = await reserve(db.pool, {
      reserveId: 'R-1',
      playerId: 'P-1',
      currency: 'USD',
      stake: '20.00',
      potentialPayout: '50.00',
      selections: [{ eventId: 'E-1', market: 'M', odds: '2.50', isLive: false }],
    });
    expect(res.body).toMatchObject({ status: 'REJECTED', reasonCode: 'STAKE_ABOVE_MAX' });
    expect(await getBalance(db.pool, 'P-1')).toEqual({ available: 100_000n, reserved: 0n });
  });

  it('rejects an invalid configuration without creating a version', async () => {
    const bad = {
      ...withStake('10.00'),
      weights: { ...DEFAULT_RISK_CONFIG.weights, velocity: 90 },
    };
    const pub = await publishRiskConfig(db.pool, { config: bad, changedBy: 'op', reason: 'x' });
    expect(pub.ok).toBe(false);
    expect((await loadCurrentConfig(db.pool)).version).toBe(2);
  });

  it('refuses to change the number of exposure shards at runtime', async () => {
    const c = { ...withStake('10.00'), exposureShards: 4 };
    const pub = await publishRiskConfig(db.pool, { config: c, changedBy: 'op', reason: 'x' });
    expect(pub).toMatchObject({ ok: false });
    expect(JSON.stringify(pub)).toContain('exposureShards');
  });

  it('refuses to change the number of global exposure shards at runtime', async () => {
    const c = { ...withStake('10.00'), globalExposureShards: 32 };
    const pub = await publishRiskConfig(db.pool, { config: c, changedBy: 'op', reason: 'x' });
    expect(pub).toMatchObject({ ok: false });
    expect(JSON.stringify(pub)).toContain('globalExposureShards cannot change at runtime');
  });

  it('accepts the very first publish when no version exists yet', async () => {
    const empty = await createTestDb(30);
    try {
      // The table is append-only by trigger; disable triggers on one session to simulate bootstrap.
      const admin = await empty.pool.connect();
      try {
        await admin.query("SET session_replication_role = 'replica'");
        await admin.query('DELETE FROM risk_config_versions');
      } finally {
        await admin.query('RESET session_replication_role');
        admin.release();
      }
      const pub = await publishRiskConfig(empty.pool, {
        config: { ...withStake('10.00'), globalExposureShards: 32 },
        changedBy: 'op',
        reason: 'bootstrap',
      });
      expect(pub).toMatchObject({ ok: true, version: 1 });
    } finally {
      await empty.close();
    }
  });

  it('requires a reason and an author', async () => {
    const pub = await publishRiskConfig(db.pool, {
      config: withStake('11.00'),
      changedBy: '',
      reason: ' ',
    });
    expect(pub.ok).toBe(false);
  });

  it('concurrent publications get distinct consecutive versions', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        publishRiskConfig(db.pool, {
          config: withStake(`${String(100 + i)}.00`),
          changedBy: 'op',
          reason: `change ${String(i)}`,
        }),
      ),
    );
    const versions = results.map((r) => (r.ok ? r.version : -1)).sort((a, b) => a - b);
    expect(versions).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it('lists the change history newest first, with author, reason and diff', async () => {
    const page = await listConfigHistory(db.pool, { limit: 3 });
    expect(page.items.map((i) => i.version)).toEqual([12, 11, 10]);
    expect(page.items[0]?.changedBy).toBe('op');
    expect(page.items[0]?.reason).toMatch(/change/);
    expect(page.items[0]?.changes).toEqual([expect.objectContaining({ path: 'limits.maxStake' })]);
    expect(page.nextBefore).toBe(10);

    const last = await listConfigHistory(db.pool, { limit: 50, before: 2 });
    expect(last.items).toHaveLength(1);
    expect(last.items[0]).toMatchObject({ version: 1, changedBy: 'system', changes: [] });
    expect(last.nextBefore).toBeNull();
  });
});

describe('inconsistent limits', () => {
  it('refuses to publish a minimum stake above the maximum (it would reject every bet)', async () => {
    const c = structuredClone(DEFAULT_RISK_CONFIG);
    c.limits.minStake = '100.00';
    c.limits.maxStake = '50.00';
    const res = await publishRiskConfig(db.pool, { config: c, changedBy: 'op', reason: 'typo' });
    expect(res).toEqual({
      ok: false,
      errors: [expect.stringMatching(/minStake.*maxStake/) as unknown],
    });
    const equal = structuredClone(DEFAULT_RISK_CONFIG);
    equal.limits.minStake = '50.00';
    equal.limits.maxStake = '50.00';
    const ok = await publishRiskConfig(db.pool, { config: equal, changedBy: 'op', reason: 'edge' });
    expect(ok.ok).toBe(true);
    await publishRiskConfig(db.pool, {
      config: DEFAULT_RISK_CONFIG,
      changedBy: 'op',
      reason: 'restore',
    });
  });

  it('a version stored before the check still loads (the rule only guards publishing)', async () => {
    const c = structuredClone(DEFAULT_RISK_CONFIG);
    c.limits.minStake = '100.00';
    c.limits.maxStake = '50.00';
    await db.pool.query(
      `INSERT INTO risk_config_versions (version, config, changed_by, reason)
       SELECT MAX(version) + 1, $1, 'legacy', 'legacy' FROM risk_config_versions`,
      [JSON.stringify(c)],
    );
    await expect(loadCurrentConfig(db.pool)).resolves.toMatchObject({
      config: { limits: { minStake: '100.00' } },
    });
    await publishRiskConfig(db.pool, {
      config: DEFAULT_RISK_CONFIG,
      changedBy: 'op',
      reason: 'restore',
    });
  });
});
