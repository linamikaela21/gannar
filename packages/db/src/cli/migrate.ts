import { migrate } from '../migrate';
import { createPool } from '../pool';

// Migrations use the direct (non-pooled) URL when available (Neon pooler is transaction-mode).
const pool = createPool(process.env.DATABASE_URL_DIRECT || process.env.DATABASE_URL);
try {
  const applied = await migrate(pool);
  console.log(applied.length ? `applied: ${applied.join(', ')}` : 'database is up to date');
} finally {
  await pool.end();
}
