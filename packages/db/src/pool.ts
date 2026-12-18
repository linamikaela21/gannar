import pg from 'pg';

export function createPool(url = process.env.DATABASE_URL): pg.Pool {
  if (!url) throw new Error('DATABASE_URL is not set');
  return new pg.Pool({
    connectionString: url,
    max: Number(process.env.DB_POOL_MAX ?? 20),
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  });
}
