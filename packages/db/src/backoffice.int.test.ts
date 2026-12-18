import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './testing';
import { createPlayer } from './players';
import { reserve } from './usecases/reserve';
import {
  backofficeMetrics,
  getBackofficePlayer,
  listBackofficePlayers,
  listDecisions,
} from './backoffice';

let db: TestDb;
let seq = 0;

async function bet(playerId: string, stake: string): Promise<string> {
  const reserveId = `R-${String(++seq)}`;
  await reserve(db.pool, {
    reserveId,
    playerId,
    currency: 'USD',
    stake,
    potentialPayout: (Number(stake) * 2).toFixed(2),
    selections: [{ eventId: 'E-1', market: '1X2:HOME', odds: '2.00', isLive: false }],
  });
  return reserveId;
}

beforeAll(async () => {
  db = await createTestDb(10);
  for (const id of ['P-a', 'P-b', 'P-c']) {
    await createPlayer(db.pool, { id, currency: 'USD', initialBalance: 10_000n, displayName: id });
  }
  await bet('P-a', '10.00'); // accepted
  await bet('P-a', '500.00'); // rejected: insufficient funds (balance 100.00)
  await bet('P-b', '5.00'); // accepted
});
afterAll(async () => {
  await db.close();
});

describe('listBackofficePlayers', () => {
  it('returns risk level, signals, analysed requests and exposure per player', async () => {
    const page = await listBackofficePlayers(db.pool, { limit: 10 });
    const a = page.items.find((p) => p.id === 'P-a');
    expect(a).toMatchObject({
      displayName: 'P-a',
      requestsAnalyzed: 2,
      accepted: 1,
      rejected: 1,
      openLiability: '10.00',
      available: '90.00',
    });
    expect(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).toContain(a?.level);
    expect(typeof a?.score).toBe('number');
    expect(Object.keys(a?.signals ?? {})).toContain('velocity');
    // a player without requests has no level yet
    expect(page.items.find((p) => p.id === 'P-c')).toMatchObject({
      requestsAnalyzed: 0,
      level: null,
    });
  });

  it('paginates with a cursor without repeating or skipping players', async () => {
    const first = await listBackofficePlayers(db.pool, { limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).toBeTruthy();
    const second = await listBackofficePlayers(db.pool, {
      limit: 2,
      cursor: first.nextCursor ?? '',
    });
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    const ids = [...first.items, ...second.items].map((p) => p.id).sort();
    expect(ids).toEqual(['P-a', 'P-b', 'P-c']);
  });

  it('rejects a malformed cursor', async () => {
    await expect(listBackofficePlayers(db.pool, { cursor: 'garbage' })).rejects.toThrow(/cursor/i);
  });
});

describe('getBackofficePlayer', () => {
  it('returns one player, or undefined when it does not exist', async () => {
    expect(await getBackofficePlayer(db.pool, 'P-a')).toMatchObject({
      id: 'P-a',
      requestsAnalyzed: 2,
    });
    expect(await getBackofficePlayer(db.pool, 'nope')).toBeUndefined();
  });
});

describe('listDecisions', () => {
  it('lists newest first and filters by player and outcome', async () => {
    const all = await listDecisions(db.pool, { limit: 10 });
    expect(all.items.map((d) => d.reserveId)).toEqual(['R-3', 'R-2', 'R-1']);

    const rejected = await listDecisions(db.pool, { playerId: 'P-a', outcome: 'REJECTED' });
    expect(rejected.items).toHaveLength(1);
    expect(rejected.items[0]).toMatchObject({
      reserveId: 'R-2',
      outcome: 'REJECTED',
      reasonCode: 'INSUFFICIENT_FUNDS',
    });
    expect(rejected.items[0]?.reason).toBeTruthy();
  });

  it('paginates with a cursor', async () => {
    const first = await listDecisions(db.pool, { limit: 2 });
    const second = await listDecisions(db.pool, { limit: 2, cursor: first.nextCursor ?? '' });
    expect([...first.items, ...second.items].map((d) => d.reserveId)).toEqual([
      'R-3',
      'R-2',
      'R-1',
    ]);
    expect(second.nextCursor).toBeNull();
  });
});

describe('backofficeMetrics', () => {
  it('summarises recent decisions, latency, reasons and exposure', async () => {
    const m = await backofficeMetrics(db.pool);
    expect(m).toMatchObject({ decisions: 3, accepted: 2, rejected: 1, openBets: 2 });
    expect(m.rejectRatePct).toBeCloseTo(33.3, 1);
    expect(m.latencyP95Ms).toBeGreaterThanOrEqual(m.latencyP50Ms);
    expect(m.topReasons).toEqual([{ reasonCode: 'INSUFFICIENT_FUNDS', count: 1 }]);
    expect(m.globalExposure).toBe('15.00');
    expect(m.windowMinutes).toBe(5);
  });
});
