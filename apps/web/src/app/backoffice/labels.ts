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
  EVENT_LIABILITY: 'Exposición por evento',
  MARKET_LIABILITY: 'Exposición por mercado',
  GLOBAL_LIABILITY: 'Exposición global',
};

export function limitLabel(code: string): string {
  return LIMIT_LABEL[code] ?? code;
}
