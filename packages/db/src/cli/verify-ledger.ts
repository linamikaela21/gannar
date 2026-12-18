import { createPool } from '../pool';
import { verifyLedger } from '../usecases/verify';

const pool = createPool();
try {
  const report = await verifyLedger(pool);
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.ok ? 0 : 1;
} finally {
  await pool.end();
}
