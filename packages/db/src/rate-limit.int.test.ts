import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hitRateLimit } from './rate-limit';
import { createTestDb, type TestDb } from './testing';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb(30);
});
afterAll(async () => {
  await db.close();
});

describe('hitRateLimit', () => {
  it('allows `limit` hits per window and refuses the rest with a retry-after', async () => {
    const rule = { bucket: 'create:1.2.3.4', limit: 3, windowSeconds: 3600 };
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await hitRateLimit(db.pool, rule));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false, false]);
    const last = results.at(-1);
    expect(last?.retryAfterSeconds).toBeGreaterThan(0);
    expect(last?.retryAfterSeconds).toBeLessThanOrEqual(3600);
  });

  it('counts buckets independently', async () => {
    const a = { bucket: 'bet:a', limit: 1, windowSeconds: 60 };
    const b = { bucket: 'bet:b', limit: 1, windowSeconds: 60 };
    expect((await hitRateLimit(db.pool, a)).allowed).toBe(true);
    expect((await hitRateLimit(db.pool, b)).allowed).toBe(true);
    expect((await hitRateLimit(db.pool, a)).allowed).toBe(false);
  });

  it('never lets concurrent hits exceed the limit', async () => {
    const rule = { bucket: 'burst', limit: 10, windowSeconds: 3600 };
    const results = await Promise.all(
      Array.from({ length: 25 }, () => hitRateLimit(db.pool, rule)),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(10);
  });

  it('opens again in the next window', async () => {
    const rule = { bucket: 'short', limit: 1, windowSeconds: 1 };
    // Start right after a window boundary so both first hits land in the same window.
    await new Promise((r) => setTimeout(r, 1000 - (Date.now() % 1000) + 20));
    expect((await hitRateLimit(db.pool, rule)).allowed).toBe(true);
    expect((await hitRateLimit(db.pool, rule)).allowed).toBe(false);
    await new Promise((r) => setTimeout(r, 1100));
    expect((await hitRateLimit(db.pool, rule)).allowed).toBe(true);
  });
});
