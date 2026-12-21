import type { LimitCheck, RiskConfig, RiskLevel, Signal, SignalName } from '@gannar/core';
import type pg from 'pg';

export interface DecisionLimit extends Omit<LimitCheck, 'code'> {
  code: string;
}

export interface NewDecision {
  reserveId: string;
  playerId: string;
  outcome: 'ACCEPTED' | 'REJECTED';
  reasonCode: string | null;
  reason: string | null;
  score: number | null;
  level: RiskLevel | null;
  /** The player's own level (after any override) when the bet was decided. */
  playerLevel: RiskLevel | null;
  signals: Partial<Record<SignalName, Signal>>;
  limits: DecisionLimit[];
  exposure: Record<string, unknown>;
  configVersion: number;
  timings: Record<string, number>;
  latencyMs: number;
}

export interface Decision extends NewDecision {
  id: number;
  /** The exact rules in force for this decision (immutable version row). */
  config: RiskConfig;
  createdAt: Date;
}

/** Persists a decision inside the reserve transaction (it commits or rolls back with it). */
export async function recordDecision(client: pg.PoolClient, d: NewDecision): Promise<number> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO risk_decisions (reserve_id, player_id, outcome, reason_code, reason, score, level,
                                 signals, limits, exposure, config_version, timings, latency_ms,
                                 player_level)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [
      d.reserveId,
      d.playerId,
      d.outcome,
      d.reasonCode,
      d.reason,
      d.score,
      d.level,
      JSON.stringify(d.signals),
      JSON.stringify(d.limits),
      JSON.stringify(d.exposure),
      d.configVersion,
      JSON.stringify(d.timings),
      d.latencyMs.toFixed(3),
      d.playerLevel,
    ],
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('decision insert returned no id');
  return Number(id);
}

interface DecisionRow {
  id: string;
  reserve_id: string;
  player_id: string;
  outcome: 'ACCEPTED' | 'REJECTED';
  reason_code: string | null;
  reason: string | null;
  score: number | null;
  level: RiskLevel | null;
  player_level: RiskLevel | null;
  signals: Partial<Record<SignalName, Signal>>;
  limits: DecisionLimit[];
  exposure: Record<string, unknown>;
  config_version: number;
  config: RiskConfig;
  timings: Record<string, number>;
  latency_ms: string;
  created_at: Date;
}

export function toDecision(r: DecisionRow): Decision {
  return {
    id: Number(r.id),
    reserveId: r.reserve_id,
    playerId: r.player_id,
    outcome: r.outcome,
    reasonCode: r.reason_code,
    reason: r.reason,
    score: r.score,
    level: r.level,
    playerLevel: r.player_level,
    signals: r.signals,
    limits: r.limits,
    exposure: r.exposure,
    configVersion: r.config_version,
    config: r.config,
    timings: r.timings,
    latencyMs: Number(r.latency_ms),
    createdAt: r.created_at,
  };
}

export const DECISION_SELECT = `
  SELECT d.*, c.config FROM risk_decisions d
    JOIN risk_config_versions c ON c.version = d.config_version`;

export async function getDecision(pool: pg.Pool, id: number): Promise<Decision | undefined> {
  const { rows } = await pool.query<DecisionRow>(`${DECISION_SELECT} WHERE d.id = $1`, [id]);
  const r = rows[0];
  return r && toDecision(r);
}
