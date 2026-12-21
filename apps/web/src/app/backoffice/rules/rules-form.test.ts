import { DEFAULT_RISK_CONFIG, riskConfigSchema } from '@gannar/core';
import { describe, expect, it } from 'vitest';
import { changeText, fieldsToConfig, ruleErrorText, ruleFields } from './rules-form';

describe('rule fields', () => {
  const fields = ruleFields(DEFAULT_RISK_CONFIG);

  it('lists every leaf of the config with a Spanish label and its value as text', () => {
    const maxStake = fields.find((f) => f.path === 'limits.maxStake');
    expect(maxStake).toMatchObject({ label: 'Monto máximo', value: '5000.00', kind: 'money' });
    expect(fields.find((f) => f.path === 'weights.velocity')).toMatchObject({
      value: '15',
      kind: 'number',
    });
    expect(fields).toHaveLength(32);
    expect(fields.find((f) => f.path === 'playerLevelDecaySec')).toMatchObject({
      label: 'Baja del nivel del jugador sin riesgo (s)',
      value: '86400',
    });
    expect(fields.find((f) => f.path === 'liveFactorBps')).toMatchObject({
      label: 'Factor en vivo (pb)',
      value: '5000',
      kind: 'number',
      readOnly: false,
    });
  });

  it('marks both shard counts read only (they cannot change at runtime)', () => {
    expect(fields.find((f) => f.path === 'exposureShards')?.readOnly).toBe(true);
    expect(fields.find((f) => f.path === 'globalExposureShards')).toMatchObject({
      label: 'Shards de exposición global',
      value: '64',
      readOnly: true,
    });
    expect(fields.find((f) => f.path === 'limits.maxStake')?.readOnly).toBe(false);
  });

  it('rebuilds the same config from unchanged values', () => {
    const values = Object.fromEntries(fields.map((f) => [f.path, f.value]));
    expect(fieldsToConfig(values, DEFAULT_RISK_CONFIG)).toEqual(DEFAULT_RISK_CONFIG);
  });

  it('applies edits, parsing numbers and keeping money as strings', () => {
    const values = Object.fromEntries(fields.map((f) => [f.path, f.value]));
    values['limits.maxStake'] = ' 100.00 ';
    values['signals.velocityThreshold'] = '12';
    const next = riskConfigSchema.parse(fieldsToConfig(values, DEFAULT_RISK_CONFIG));
    expect(next.limits.maxStake).toBe('100.00');
    expect(next.signals.velocityThreshold).toBe(12);
  });

  it('leaves a non-integer number as text so validation reports it', () => {
    const values = Object.fromEntries(fields.map((f) => [f.path, f.value]));
    values['weights.velocity'] = '1.5';
    expect(riskConfigSchema.safeParse(fieldsToConfig(values, DEFAULT_RISK_CONFIG)).success).toBe(
      false,
    );
  });
});

describe('changeText', () => {
  it('describes a change with its label', () => {
    expect(changeText({ path: 'limits.maxStake', from: '5000.00', to: '100.00' })).toBe(
      'Monto máximo: 5000.00 → 100.00',
    );
  });

  it('falls back to the path for unknown keys and shows missing values as —', () => {
    expect(changeText({ path: 'x.y', from: undefined, to: 3 })).toBe('x.y: — → 3');
  });
});

describe('ruleErrorText', () => {
  it.each([
    ['weights: weights must add up to 100', 'Los pesos deben sumar 100.'],
    [
      'levelThresholds: thresholds must be increasing (medium < high < critical)',
      'Los umbrales deben ser crecientes: MEDIUM < HIGH < CRITICAL.',
    ],
    ['limits.minStake: invalid money', 'Monto mínimo: tiene que ser un monto, por ejemplo 100.00.'],
    ['limits.maxOdds: invalid odds', 'Cuota máxima: tiene que ser una cuota, por ejemplo 2.50.'],
    [
      'weights.velocity: Invalid input: expected number, received string',
      'Peso: frecuencia de apuestas: tiene que ser un número entero.',
    ],
    [
      'signals.velocityWindowSec: Too small: expected number to be >=5',
      'Ventana de frecuencia (s): tiene que ser al menos 5.',
    ],
    [
      'levelFactorsBps.LOW: Too big: expected number to be <=10000',
      'Factor LOW (pb): no puede superar 10000.',
    ],
    ['reason is required', 'Escribí el motivo del cambio.'],
    [
      'exposureShards cannot change at runtime (current 8)',
      'Los shards de exposición no se pueden cambiar.',
    ],
    [
      'globalExposureShards cannot change at runtime (current 64)',
      'Los shards de exposición no se pueden cambiar.',
    ],
    ['limits.maxStake: something odd', 'Monto máximo: valor inválido.'],
    ['totally unknown', 'Revisá los valores: hay uno inválido.'],
  ])('%s', (raw, text) => {
    expect(ruleErrorText(raw)).toBe(text);
  });
});
