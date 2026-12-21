import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './testing';
import { createPlayer, getBalance } from './players';
import { getBackofficePlayer } from './backoffice';
import { getDecision } from './decisions';
import { listConfigHistory, loadCurrentConfig, publishRiskConfig } from './config';
import { listLevelOverrides, listPlayerLevelChanges, setPlayerLevelOverride } from './player-level';
import { reserve } from './usecases/reserve';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb(30);
});
afterAll(async () => {
  await db.close();
});

let n = 0;
const bet = (playerId: string, stake: string, odds: string, payout: string) =>
  reserve(db.pool, {
    reserveId: `R-${String(++n)}`,
    playerId,
    currency: 'USD',
    stake,
    potentialPayout: payout,
    selections: [{ eventId: `E-${String(n)}`, market: 'M', odds, isLive: false }],
  });

const admin = { changedBy: 'Ana Admin', changedById: 'auth0|ana' };

describe('persistent player risk level', () => {
  it('keeps the riskiest level seen: a calm bet after a risky one does not lower it', async () => {
    await createPlayer(db.pool, { id: 'P-1', currency: 'USD', initialBalance: 1_000_000n });
    const risky = await bet('P-1', '1000.00', '11.00', '11000.00');
    expect(risky.body).toMatchObject({ status: 'ACCEPTED' });
    const afterRisky = await getBackofficePlayer(db.pool, 'P-1');
    expect(afterRisky?.level).not.toBe('LOW');

    await bet('P-1', '2.00', '1.50', '3.00');
    const p = await getBackofficePlayer(db.pool, 'P-1');
    expect(p?.lastLevel).toBe('LOW'); // the last request on its own
    expect(p?.autoLevel).toBe(afterRisky?.level); // the player keeps the riskier level
    expect(p?.level).toBe(afterRisky?.level);
    expect(p?.levelOverride).toBeNull();
  });

  it('an ADMIN override is applied to the next bet caps and recorded in the decision', async () => {
    await createPlayer(db.pool, { id: 'P-2', currency: 'USD', initialBalance: 1_000_000n });
    const set = await setPlayerLevelOverride(db.pool, {
      playerId: 'P-2',
      level: 'CRITICAL',
      reason: 'Matched a known bonus-abuse ring',
      ...admin,
    });
    expect(set).toEqual({ ok: true });

    // 600.00 fits the LOW caps (5000) but not CRITICAL (10 % = 500.00).
    const res = await bet('P-2', '600.00', '2.00', '1200.00');
    expect(res.body).toMatchObject({ status: 'REJECTED', reasonCode: 'STAKE_ABOVE_MAX' });
    expect(await getBalance(db.pool, 'P-2')).toEqual({ available: 1_000_000n, reserved: 0n });
    const decisionId = (res.body as { decisionId: number }).decisionId;
    const d = await getDecision(db.pool, decisionId);
    expect(d?.playerLevel).toBe('CRITICAL');
    expect(d?.limits.find((l) => l.code === 'STAKE_ABOVE_MAX')).toMatchObject({
      limit: '500.00',
      passed: false,
    });

    const p = await getBackofficePlayer(db.pool, 'P-2');
    expect(p).toMatchObject({ level: 'CRITICAL', levelOverride: 'CRITICAL' });
  });

  it('clearing the override returns the player to its automatic level; every change is audited', async () => {
    const cleared = await setPlayerLevelOverride(db.pool, {
      playerId: 'P-2',
      level: null,
      reason: 'Ring investigation closed',
      ...admin,
    });
    expect(cleared).toEqual({ ok: true });
    const p = await getBackofficePlayer(db.pool, 'P-2');
    expect(p?.levelOverride).toBeNull();
    expect(p?.level).toBe(p?.autoLevel ?? 'LOW');

    const history = await listPlayerLevelChanges(db.pool, 'P-2');
    expect(history.map((h) => h.level)).toEqual([null, 'CRITICAL']); // newest first
    expect(history[1]).toMatchObject({
      reason: 'Matched a known bonus-abuse ring',
      changedBy: 'Ana Admin',
      changedById: 'auth0|ana',
    });
  });

  it('refuses an override without reason or for an unknown player, changing nothing', async () => {
    expect(
      await setPlayerLevelOverride(db.pool, {
        playerId: 'P-1',
        level: 'HIGH',
        reason: ' ',
        ...admin,
      }),
    ).toMatchObject({ ok: false, errors: ['reason is required'] });
    expect(
      await setPlayerLevelOverride(db.pool, {
        playerId: 'nope',
        level: 'HIGH',
        reason: 'x',
        ...admin,
      }),
    ).toMatchObject({ ok: false, errors: ['unknown player'] });
    expect(await listPlayerLevelChanges(db.pool, 'P-1')).toEqual([]);
  });

  it('the override audit trail is append-only', async () => {
    await expect(
      db.pool.query('UPDATE player_level_changes SET reason = $1', ['x']),
    ).rejects.toThrow(/append-only/);
    await expect(db.pool.query('DELETE FROM player_level_changes')).rejects.toThrow(/append-only/);
  });
});

describe('players with a manual level (admin area)', () => {
  it('lists only players whose override is in force, with the latest reason and author', async () => {
    await createPlayer(db.pool, { id: 'P-3', currency: 'USD', initialBalance: 1_000n });
    await setPlayerLevelOverride(db.pool, {
      playerId: 'P-3',
      level: 'HIGH',
      reason: 'Chargeback history',
      ...admin,
    });
    const list = await listLevelOverrides(db.pool);
    expect(list.map((o) => o.playerId)).toEqual(['P-3']); // P-2 was cleared
    expect(list[0]).toMatchObject({
      level: 'HIGH',
      reason: 'Chargeback history',
      changedBy: 'Ana Admin',
    });
  });
});

describe('rule changes keep a stable author identity', () => {
  it('stores the Auth0 subject next to the display name', async () => {
    const { config } = await loadCurrentConfig(db.pool);
    const pub = await publishRiskConfig(db.pool, { config, reason: 'Same rules', ...admin });
    expect(pub.ok).toBe(true);
    const history = await listConfigHistory(db.pool, { limit: 1 });
    expect(history.items[0]).toMatchObject({ changedBy: 'Ana Admin', changedById: 'auth0|ana' });
  });
});
