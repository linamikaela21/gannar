import { riskConfigSchema, type RiskConfig } from '@gannar/core';
import type pg from 'pg';

export interface VersionedConfig {
  version: number;
  config: RiskConfig;
}

let cached: VersionedConfig | undefined;

/**
 * Current risk configuration, read inside the caller's transaction.
 * The version number is checked on every call (one indexed row); the JSON is only re-read
 * and re-validated when the version changes. Never cached by time: a limit change committed
 * before this transaction's snapshot always applies.
 */
export async function loadCurrentConfig(db: pg.PoolClient | pg.Pool): Promise<VersionedConfig> {
  const { rows } = await db.query<{ version: number }>(
    'SELECT version FROM risk_config_versions ORDER BY version DESC LIMIT 1',
  );
  const version = rows[0]?.version;
  if (version === undefined) throw new Error('No risk configuration found; run migrations');
  if (cached?.version === version) return cached;
  const full = await db.query<{ config: unknown }>(
    'SELECT config FROM risk_config_versions WHERE version = $1',
    [version],
  );
  cached = { version, config: riskConfigSchema.parse(full.rows[0]?.config) };
  return cached;
}
