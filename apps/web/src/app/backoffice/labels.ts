import {
  formatMoney,
  isMoney,
  parseMoney,
  type RiskConfig,
  type RiskLevel,
  type Signal,
  type SignalName,
} from '@gannar/core';
import type { Tone } from '@/components/ui';

const SIGNAL_LABEL: Record<SignalName, string> = {
  playerExposure: 'Exposición del jugador',
  velocity: 'Frecuencia de apuestas',
  stakeJump: 'Salto de monto',
  payout: 'Pago potencial',
  eventConcentration: 'Concentración en evento',
  liveShare: 'Apuestas en vivo',
  houseUtilization: 'Utilización global',
};

export interface SignalRow {
  name: SignalName;
  label: string;
  /** Signal intensity, 0..100 %. */
  pct: number;
  weight: number;
  /** Points it adds to the 0..100 score. */
  points: number;
  detail: string;
}

/** Signals in Spanish, strongest contribution first. */
export function signalRows(signals: Partial<Record<SignalName, Signal>>): SignalRow[] {
  return (Object.entries(signals) as [SignalName, Signal][])
    .map(([name, s]) => ({
      name,
      label: SIGNAL_LABEL[name],
      pct: s.valueBps / 100,
      weight: s.weight,
      points: s.points,
      detail: s.detail,
    }))
    .sort((a, b) => b.points - a.points);
}

const LEVEL_TONE: Record<RiskLevel, Tone> = {
  LOW: 'success',
  MEDIUM: 'neutral',
  HIGH: 'warning',
  CRITICAL: 'danger',
};

export function levelTone(level: RiskLevel | null): Tone {
  return level ? LEVEL_TONE[level] : 'neutral';
}

const LIMIT_LABEL: Record<string, string> = {
  STAKE_BELOW_MIN: 'Monto mínimo',
  STAKE_ABOVE_MAX: 'Monto máximo',
  PAYOUT_ABOVE_MAX: 'Pago máximo',
  ODDS_ABOVE_MAX: 'Cuota máxima',
  PLAYER_LIABILITY: 'Exposición del jugador',
  RISK_LEVEL_BLOCKED: 'Nivel de riesgo',
  LIVE_BLOCKED: 'Apuestas en vivo',
  EVENT_LIABILITY: 'Exposición por evento',
  MARKET_LIABILITY: 'Exposición por mercado',
  GLOBAL_LIABILITY: 'Exposición global',
};

export function limitLabel(code: string): string {
  return LIMIT_LABEL[code] ?? code;
}

const REASON_LABEL: Record<string, string> = {
  INSUFFICIENT_FUNDS: 'Saldo insuficiente',
  STAKE_BELOW_MIN: 'Monto menor al mínimo',
  STAKE_ABOVE_MAX: 'Monto mayor al máximo',
  PAYOUT_ABOVE_MAX: 'Pago potencial mayor al máximo',
  ODDS_ABOVE_MAX: 'Cuota mayor a la máxima',
  PLAYER_LIABILITY: 'Exposición del jugador al límite',
  EVENT_LIABILITY: 'Exposición del evento al límite',
  MARKET_LIABILITY: 'Exposición del mercado al límite',
  GLOBAL_LIABILITY: 'Exposición global al límite',
  RISK_LEVEL_BLOCKED: 'Bloqueada por nivel de riesgo',
  LIVE_BLOCKED: 'Apuestas en vivo bloqueadas',
  PAYOUT_MISMATCH: 'Pago potencial inconsistente',
  CANCELLED_BEFORE_RESERVE: 'Cancelada antes de reservar',
};

/** Why a bet was rejected, in plain Spanish; internal codes never reach the screen. */
export function reasonLabel(code: string | null | undefined): string {
  if (!code) return '—';
  return REASON_LABEL[code] ?? 'Otro motivo';
}

const PHASES = [
  ['lockMs', 'Espera del lock del jugador'],
  ['configMs', 'Carga de reglas'],
  ['scoreMs', 'Score de riesgo'],
  ['limitsMs', 'Límites'],
  ['exposureMs', 'Reserva de exposición'],
  ['writeMs', 'Escritura'],
] as const;

export interface TimingRow {
  phase: string;
  label: string;
  ms: number;
  /** Share of the measured total, 0..100. */
  pct: number;
}

/** Where the decision spent its time, phase by phase in execution order. */
export function timingRows(timings: Record<string, number>): { rows: TimingRow[]; total: number } {
  const ran = PHASES.filter(([phase]) => typeof timings[phase] === 'number');
  const total = ran.reduce((sum, [phase]) => sum + (timings[phase] ?? 0), 0);
  const rows = ran.map(([phase, label]) => {
    const ms = timings[phase] ?? 0;
    return { phase, label, ms, pct: total > 0 ? Math.round((ms / total) * 1000) / 10 : 0 };
  });
  return { rows, total: Math.round(total * 1000) / 1000 };
}

export interface ExposureRow {
  scope: string;
  key: string;
  /** Exposure before this bet. */
  before: string;
  /** Before plus this bet's liability. */
  after: string;
  limit: string;
  /** after / limit, 0..100 with two decimals. */
  pct: number;
}

const SCOPE = {
  event: ['Evento', 'eventLiability'],
  market: ['Mercado', 'marketLiability'],
  global: ['Global', 'globalLiability'],
} as const;

const money = (v: unknown): bigint => (typeof v === 'string' && isMoney(v) ? parseMoney(v) : 0n);

/**
 * Player and house exposure snapshot of a decision, before and after the bet, against the caps
 * of the rules version it used (the player cap before the level factor).
 */
export function exposureRows(exposure: Record<string, unknown>, config: RiskConfig): ExposureRow[] {
  const scopes = exposure.scopes as Record<string, string> | undefined;
  if (!scopes || exposure.playerOpenLiability === undefined) return [];
  const liability = money(exposure.liability);
  const row = (scope: string, key: string, before: bigint, limit: bigint): ExposureRow => {
    const after = before + liability;
    return {
      scope,
      key,
      before: formatMoney(before),
      after: formatMoney(after),
      limit: formatMoney(limit),
      pct: limit > 0n ? Number((after * 10_000n) / limit) / 100 : 100,
    };
  };
  const rows = [
    row(
      'Jugador',
      '',
      money(exposure.playerOpenLiability),
      parseMoney(config.limits.playerLiability),
    ),
  ];
  const order = (id: string) => Object.keys(SCOPE).indexOf(id.slice(0, id.indexOf(':')));
  const entries = Object.entries(scopes).sort(([a], [b]) => order(a) - order(b));
  for (const [id, value] of entries) {
    const sep = id.indexOf(':');
    const kind = id.slice(0, sep) as keyof typeof SCOPE;
    const meta = SCOPE[kind] as (typeof SCOPE)[keyof typeof SCOPE] | undefined;
    if (!meta) continue;
    const key = kind === 'global' ? '' : id.slice(sep + 1);
    rows.push(row(meta[0], key, money(value), parseMoney(config.limits[meta[1]])));
  }
  return rows;
}
