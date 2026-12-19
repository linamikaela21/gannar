import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createTestDb, type TestDb } from '@gannar/db/testing';
import { handleHealth } from './health-handler';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb(3);
});
afterAll(async () => {
  await db.close();
});

describe('GET /api/health', () => {
  it('liveness (no ?deep) answers 200 without touching the database', async () => {
    const res = await handleHealth(new Request('http://t/api/health'), { pool: undefined });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok', check: 'liveness' });
  });

  it('readiness (?deep=1) answers 200 with the database report when healthy', async () => {
    const res = await handleHealth(new Request('http://t/api/health?deep=1'), { pool: db.pool });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toMatchObject({
      status: 'ok',
      check: 'readiness',
      database: { ok: true },
    });
  });

  it('readiness answers 503 when the database is down so a load balancer drops the instance', async () => {
    const dead = new pg.Pool({
      connectionString: 'postgres://x:y@127.0.0.1:1/none',
      connectionTimeoutMillis: 500,
    });
    dead.on('error', () => undefined);
    const res = await handleHealth(new Request('http://t/api/health?deep=1'), { pool: dead });
    await dead.end();
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ status: 'down' });
  });
});
