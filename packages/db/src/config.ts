import {
  diffConfig,
  exposureShardsFor,
  parseMoney,
  riskConfigSchema,
  type ConfigChange,
  type RiskConfig,
} from '@gannar/core';
import type pg from 'pg';
import { withTransaction } from './tx';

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

/**
 * Cross-field rules checked when publishing only. Versions already stored keep loading (the
 * schema stays as it was), so a past version never stops reserves from working.
 */
function consistencyErrors(config: RiskConfig): string[] {
  const { minStake, maxStake } = config.limits;
  return parseMoney(minStake) > parseMoney(maxStake)
    ? [`limits: minStake ${minStake} is above maxStake ${maxStake} (every bet would be rejected)`]
    : [];
}

export type PublishResult = { ok: true; version: number } | { ok: false; errors: string[] };

/**
 * Publishes a new configuration version (append-only: the history is the audit log).
 * Publishers are serialised with an EXCLUSIVE table lock, which does NOT block the plain
 * SELECTs used by reserve, so betting traffic is unaffected.
 */
export async function publishRiskConfig(
  pool: pg.Pool,
  input: { config: unknown; changedBy: string; changedById?: string; reason: string },
): Promise<PublishResult> {
  const errors: string[] = [];
  if (!input.changedBy.trim()) errors.push('changedBy is required');
  if (!input.reason.trim()) errors.push('reason is required');
  const parsed = riskConfigSchema.safeParse(input.config);
  if (!parsed.success) {
    errors.push(...parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  }
  if (parsed.success) errors.push(...consistencyErrors(parsed.data));
  if (errors.length > 0 || !parsed.success) return { ok: false, errors };

  return withTransaction(pool, async (client) => {
    await client.query('LOCK TABLE risk_config_versions IN EXCLUSIVE MODE');
    const { rows } = await client.query<{ version: number; config: RiskConfig }>(
      'SELECT version, config FROM risk_config_versions ORDER BY version DESC LIMIT 1',
    );
    const current = rows[0];
    if (current && current.config.exposureShards !== parsed.data.exposureShards) {
      // Changing N would strand exposure on shards that are no longer counted.
      return {
        ok: false as const,
        errors: [
          `exposureShards cannot change at runtime (current ${String(current.config.exposureShards)})`,
        ],
      };
    }
    // No previous version (bootstrap): nothing to strand, any shard count is allowed.
    const globalNow = current ? exposureShardsFor(current.config, 'global') : undefined;
    if (globalNow != null && globalNow !== exposureShardsFor(parsed.data, 'global')) {
      return {
        ok: false as const,
        errors: [`globalExposureShards cannot change at runtime (current ${String(globalNow)})`],
      };
    }
    const version = (current?.version ?? 0) + 1;
    await client.query(
      `INSERT INTO risk_config_versions (version, config, changed_by, changed_by_id, reason)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        version,
        JSON.stringify(parsed.data),
        input.changedBy.trim(),
        input.changedById ?? null,
        input.reason.trim(),
      ],
    );
    return { ok: true as const, version };
  });
}

export interface ConfigHistoryItem {
  version: number;
  changedBy: string;
  /** Stable identity of the author (Auth0 subject); null for versions saved before it existed. */
  changedById: string | null;
  reason: string;
  createdAt: Date;
  config: RiskConfig;
  changes: ConfigChange[];
}

/** Change history, newest first, keyset-paginated by version, each with its diff. */
export async function listConfigHistory(
  pool: pg.Pool,
  opts: { limit: number; before?: number },
): Promise<{ items: ConfigHistoryItem[]; nextBefore: number | null }> {
  const limit = Math.max(1, Math.min(100, opts.limit));
  const { rows } = await pool.query<{
    version: number;
    config: RiskConfig;
    changed_by: string;
    changed_by_id: string | null;
    reason: string;
    created_at: Date;
  }>(
    `SELECT version, config, changed_by, changed_by_id, reason, created_at FROM risk_config_versions
      WHERE ($1::int IS NULL OR version < $1)
      ORDER BY version DESC LIMIT $2`,
    [opts.before ?? null, limit + 1], // one extra row: previous version for the last diff
  );
  const items = rows.slice(0, limit).map((r, i) => {
    const prev = rows[i + 1];
    return {
      version: r.version,
      changedBy: r.changed_by,
      changedById: r.changed_by_id,
      reason: r.reason,
      createdAt: r.created_at,
      config: r.config,
      changes: prev ? diffConfig(prev.config, r.config) : [],
    };
  });
  const last = items.at(-1);
  return { items, nextBefore: rows.length > limit && last ? last.version : null };
}
