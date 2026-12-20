import type { RiskLevel, Signal, SignalName } from '@gannar/core';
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
