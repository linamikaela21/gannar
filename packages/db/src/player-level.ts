import type { RiskLevel } from '@gannar/core';
import type pg from 'pg';
import { withTransaction } from './tx';

export interface PlayerLevelChange {
  /** null: the override was cleared and the automatic level applies again. */
  level: RiskLevel | null;
  reason: string;
  changedBy: string;
  /** Stable identity of the author (Auth0 subject). */
  changedById: string;
  createdAt: Date;
}

export interface PlayerLevelOverrideInput {
  playerId: string;
  level: RiskLevel | null;
  reason: string;
  changedBy: string;
  changedById: string;
}

/**
 * Sets (or clears, with `level: null`) the manual level of a player. Taken under the player
 * row lock, like every money decision, so a bet in flight sees either the old or the new level.
 * The change and its author are recorded in an append-only table.
 */
export async function setPlayerLevelOverride(
  pool: pg.Pool,
  input: PlayerLevelOverrideInput,
): Promise<{ ok: true } | { ok: false; errors: string[] }> {
  const reason = input.reason.trim();
  if (!reason) return { ok: false, errors: ['reason is required'] };
  return withTransaction(pool, async (client) => {
    const locked = await client.query('SELECT 1 FROM players WHERE id = $1 FOR UPDATE', [
      input.playerId,
    ]);
    if (locked.rowCount === 0) return { ok: false as const, errors: ['unknown player'] };
    await client.query(
      'UPDATE players SET risk_level_override = $2, updated_at = now() WHERE id = $1',
      [input.playerId, input.level],
    );
    await client.query(
      `INSERT INTO player_level_changes (player_id, level, reason, changed_by, changed_by_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [input.playerId, input.level, reason, input.changedBy, input.changedById],
    );
    return { ok: true as const };
  });
}

/** Override history of a player, newest first. */
export async function listPlayerLevelChanges(
  pool: pg.Pool,
  playerId: string,
  limit = 50,
): Promise<PlayerLevelChange[]> {
  const { rows } = await pool.query<{
    level: RiskLevel | null;
    reason: string;
    changed_by: string;
    changed_by_id: string;
    created_at: Date;
  }>(
    `SELECT level, reason, changed_by, changed_by_id, created_at FROM player_level_changes
      WHERE player_id = $1 ORDER BY id DESC LIMIT $2`,
    [playerId, limit],
  );
  return rows.map((r) => ({
    level: r.level,
    reason: r.reason,
    changedBy: r.changed_by,
    changedById: r.changed_by_id,
    createdAt: r.created_at,
  }));
}

export interface LevelOverride {
  playerId: string;
  displayName: string;
  level: RiskLevel;
  /** Automatic level the override is hiding. */
  autoLevel: RiskLevel | null;
  reason: string;
  changedBy: string;
  createdAt: Date;
}

/** Players whose manual level is in force, with the change that set it, newest first. */
export async function listLevelOverrides(pool: pg.Pool, limit = 100): Promise<LevelOverride[]> {
  const { rows } = await pool.query<{
    id: string;
    display_name: string | null;
    risk_level_override: RiskLevel;
    risk_level: RiskLevel | null;
    reason: string;
    changed_by: string;
    created_at: Date;
  }>(
    `SELECT p.id, p.display_name, p.risk_level_override, p.risk_level,
            c.reason, c.changed_by, c.created_at
       FROM players p
       CROSS JOIN LATERAL (
         SELECT reason, changed_by, created_at FROM player_level_changes
          WHERE player_id = p.id ORDER BY id DESC LIMIT 1) c
      WHERE p.risk_level_override IS NOT NULL
      ORDER BY c.created_at DESC
      LIMIT $1`,
    [limit],
  );
  return rows.map((r) => ({
    playerId: r.id,
    displayName: r.display_name ?? r.id,
    level: r.risk_level_override,
    autoLevel: r.risk_level,
    reason: r.reason,
    changedBy: r.changed_by,
    createdAt: r.created_at,
  }));
}
