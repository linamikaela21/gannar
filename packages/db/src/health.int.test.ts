import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createTestDb, type TestDb } from './testing';
import { checkHealth } from './health';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb(5);
});
afterAll(async () => {
  await db.close();
});

describe('checkHealth', () => {
  it('reports ok with database latency, applied migrations and an empty backlog', async () => {
    const h = await checkHealth(db.pool);
    expect(h.status).toBe('ok');
    expect(h.database.ok).toBe(true);
    expect(h.database.latencyMs).toBeGreaterThanOrEqual(0);
    expect(h.migrations.applied).toContain('001_init.sql');
    expect(h.settlements).toEqual({ pending: 0, waitingDebit: 0, failed: 0, oldestPendingSec: 0 });
    expect(h.reservations.overdue).toBe(0);
  });

  it('is degraded when settlements failed or the backlog is older than the threshold', async () => {
    await db.pool.query(
      `INSERT INTO settlement_inbox (reserve_id, player_id, result, status, received_at)
       VALUES ('R-old', 'P-1', 'LOST', 'PENDING', now() - interval '10 minutes'),
              ('R-bad', 'P-1', 'LOST', 'FAILED',  now())`,
    );
    const h = await checkHealth(db.pool, { maxBacklogAgeSec: 120 });
    expect(h.status).toBe('degraded');
    expect(h.settlements.pending).toBe(1);
    expect(h.settlements.failed).toBe(1);
    expect(h.settlements.oldestPendingSec).toBeGreaterThanOrEqual(599);
    expect(h.issues).toEqual(
      expect.arrayContaining([expect.stringMatching(/failed/), expect.stringMatching(/backlog/)]),
    );
  });

  it('reports down, without throwing, when the database is unreachable', async () => {
    const dead = new pg.Pool({
      connectionString: 'postgres://x:y@127.0.0.1:1/none',
      connectionTimeoutMillis: 500,
    });
    dead.on('error', () => undefined);
    const h = await checkHealth(dead);
    await dead.end();
    expect(h.status).toBe('down');
    expect(h.database.ok).toBe(false);
    expect(h.database.error).toBeTruthy();
  });
});
