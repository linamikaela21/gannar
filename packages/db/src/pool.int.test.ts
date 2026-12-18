import { describe, expect, it } from 'vitest';
import pg from 'pg';
import { createPool } from './pool';

const URL = process.env.TEST_DATABASE_URL ?? 'postgres://gannar:gannar@localhost:55432/gannar';

describe('createPool', () => {
  it('survives the database killing its idle connections (restart) and reconnects', async () => {
    const errors: unknown[] = [];
    const pool = createPool(URL, { onError: (e) => errors.push(e) });
    await pool.query("SELECT set_config('application_name', 'pool-resilience-test', false)");
    await pool.query('SELECT 1'); // leaves an idle client in the pool

    const admin = new pg.Client({ connectionString: URL });
    await admin.connect();
    await admin.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
        WHERE application_name = 'pool-resilience-test'`,
    );
    await admin.end();
    await new Promise((r) => setTimeout(r, 300));

    // Without an 'error' listener Node would have crashed the whole process by now.
    expect(errors.length).toBeGreaterThanOrEqual(1);
    const { rows } = await pool.query<{ ok: number }>('SELECT 1 AS ok');
    expect(rows[0]?.ok).toBe(1);
    await pool.end();
  });
});
