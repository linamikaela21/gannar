import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { migrate } from './migrate';

export interface TestDb {
  pool: pg.Pool;
  schema: string;
  close: () => Promise<void>;
}

const DEFAULT_URL = 'postgres://gannar:gannar@localhost:55432/gannar';

/**
 * Real PostgreSQL, isolated per test file: a fresh schema with all migrations applied.
 * Never mocks — financial guarantees must be proven against the real engine.
 */
export async function createTestDb(poolSize = 60): Promise<TestDb> {
  const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? DEFAULT_URL;
  const schema = `t_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.end();

  const pool = new pg.Pool({
    connectionString: url,
    max: poolSize,
    options: `-c search_path=${schema}`,
  });
  await migrate(pool);

  return {
    pool,
    schema,
    close: async () => {
      await pool.end();
      const c = new pg.Client({ connectionString: url });
      await c.connect();
      await c.query(`DROP SCHEMA ${schema} CASCADE`);
      await c.end();
    },
  };
}
