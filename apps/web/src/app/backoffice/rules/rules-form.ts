import type { ConfigChange, RiskConfig } from '@gannar/core';

export interface RuleField {
  /** Dotted path in the config, e.g. `limits.maxStake`. */
  path: string;
  label: string;
  value: string;
  kind: 'money' | 'number';
  readOnly: boolean;
}

const LABELS: Record<string, string> = {
  'limits.minStake': 'Monto mínimo',
  'limits.maxStake': 'Monto máximo',
  'limits.maxPayout': 'Pago potencial máximo',
  'limits.maxOdds': 'Cuota máxima',
  'limits.playerLiability': 'Exposición máxima por jugador',
  'limits.eventLiability': 'Exposición máxima por evento',
  'limits.marketLiability': 'Exposición máxima por mercado',
  'limits.globalLiability': 'Exposición máxima global',
  'levelFactorsBps.LOW': 'Factor LOW (pb)',
  'levelFactorsBps.MEDIUM': 'Factor MEDIUM (pb)',
  'levelFactorsBps.HIGH': 'Factor HIGH (pb)',
  'levelFactorsBps.CRITICAL': 'Factor CRITICAL (pb)',
  liveFactorBps: 'Factor en vivo (pb)',
  playerLevelDecaySec: 'Baja del nivel del jugador sin riesgo (s)',
  'levelThresholds.medium': 'Umbral MEDIUM',
  'levelThresholds.high': 'Umbral HIGH',
  'levelThresholds.critical': 'Umbral CRITICAL',
  'weights.playerExposure': 'Peso: exposición del jugador',
  'weights.velocity': 'Peso: frecuencia de apuestas',
  'weights.stakeJump': 'Peso: salto de monto',
  'weights.payout': 'Peso: pago potencial',
  'weights.eventConcentration': 'Peso: concentración en evento',
  'weights.liveShare': 'Peso: apuestas en vivo',
  'weights.houseUtilization': 'Peso: utilización global',
  'signals.velocityWindowSec': 'Ventana de frecuencia (s)',
  'signals.velocityThreshold': 'Apuestas por ventana (saturación)',
  'signals.stakeJumpSaturationPct': 'Salto de monto que satura (%)',
  'signals.ewmaAlphaBps': 'Suavizado EWMA (pb)',
  'signals.payoutReference': 'Pago de referencia',
  reservationTtlSec: 'Vencimiento de reservas (s)',
  exposureShards: 'Shards de exposición',
  globalExposureShards: 'Shards de exposición global',
};

/** Changing a shard count would strand exposure; the server refuses it too. */
const READ_ONLY = new Set(['exposureShards', 'globalExposureShards']);

function leaves(value: unknown, prefix: string, out: [string, unknown][]): [string, unknown][] {
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      leaves(v, prefix ? `${prefix}.${k}` : k, out);
    }
  } else {
    out.push([prefix, value]);
  }
  return out;
}

export function ruleLabel(path: string): string {
  return LABELS[path] ?? path;
}

/** One editable field per config leaf, in config order. */
export function ruleFields(config: RiskConfig): RuleField[] {
  return leaves(config, '', []).map(([path, value]) => ({
    path,
    label: ruleLabel(path),
    value: String(value),
    kind: typeof value === 'number' ? 'number' : 'money',
    readOnly: READ_ONLY.has(path),
  }));
}

/**
 * Config built from the form values (text by path), shaped like `base`. Integers become
 * numbers; anything else stays text so the server's schema reports it instead of guessing.
 */
export function fieldsToConfig(values: Record<string, string>, base: RiskConfig): unknown {
  const build = (node: unknown, prefix: string): unknown => {
    if (node !== null && typeof node === 'object') {
      return Object.fromEntries(
        Object.entries(node as Record<string, unknown>).map(([k, v]) => [
          k,
          build(v, prefix ? `${prefix}.${k}` : k),
        ]),
      );
    }
    const raw = (values[prefix] ?? String(node)).trim();
    if (typeof node === 'number') return /^-?\d+$/.test(raw) ? Number(raw) : raw;
    return raw;
  };
  return build(base, '');
}

const show = (v: unknown): string =>
  v === undefined || v === null ? '—' : typeof v === 'string' ? v : JSON.stringify(v);

export function changeText(c: ConfigChange): string {
  return `${ruleLabel(c.path)}: ${show(c.from)} → ${show(c.to)}`;
}

/**
 * Operator-facing text for a validation error from the server (`path: message`, English, as
 * zod and publishRiskConfig write them). Paths become field labels; unknown messages get a
 * generic sentence instead of leaking the raw text.
 */
export function ruleErrorText(raw: string): string {
  if (/weights must add up to 100/.test(raw)) return 'Los pesos deben sumar 100.';
  if (/thresholds must be increasing/.test(raw)) {
    return 'Los umbrales deben ser crecientes: MEDIUM < HIGH < CRITICAL.';
  }
  if (/reason is required/.test(raw)) return 'Escribí el motivo del cambio.';
  if (/[eE]xposureShards cannot change/.test(raw)) {
    return 'Los shards de exposición no se pueden cambiar.';
  }
  const m = /^([\w.]+): (.*)$/.exec(raw);
  if (!m?.[1] || m[2] === undefined || !(m[1] in LABELS)) {
    return 'Revisá los valores: hay uno inválido.';
  }
  const label = ruleLabel(m[1]);
  const msg = m[2];
  const small = /too small.*?(\d+)/i.exec(msg);
  const big = /too big.*?(\d+)/i.exec(msg);
  if (/invalid money/.test(msg)) return `${label}: tiene que ser un monto, por ejemplo 100.00.`;
  if (/invalid odds/.test(msg)) return `${label}: tiene que ser una cuota, por ejemplo 2.50.`;
  if (small?.[1]) return `${label}: tiene que ser al menos ${small[1]}.`;
  if (big?.[1]) return `${label}: no puede superar ${big[1]}.`;
  if (/expected (number|int)/i.test(msg)) return `${label}: tiene que ser un número entero.`;
  return `${label}: valor inválido.`;
}
