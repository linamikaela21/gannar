import { describe, expect, it } from 'vitest';
import { DEFAULT_RISK_CONFIG } from '@gannar/core';
import { exposureRows, levelTone, limitLabel, reasonLabel, signalRows, timingRows } from './labels';

describe('signalRows', () => {
  it('labels every signal in Spanish and sorts by contribution to the score', () => {
    const rows = signalRows({
      velocity: { valueBps: 2000, weight: 15, points: 3, detail: '2 requests in 60 s' },
      playerExposure: { valueBps: 8000, weight: 25, points: 20, detail: 'open liability' },
    });
    expect(rows).toEqual([
      {
        name: 'playerExposure',
        label: 'Exposición del jugador',
        pct: 80,
        weight: 25,
        points: 20,
        detail: 'open liability',
      },
      {
        name: 'velocity',
        label: 'Frecuencia de apuestas',
        pct: 20,
        weight: 15,
        points: 3,
        detail: '2 requests in 60 s',
      },
    ]);
  });

  it('handles players without signals', () => {
    expect(signalRows({})).toEqual([]);
  });
});

describe('levelTone', () => {
  it('maps risk levels to badge tones', () => {
    expect(levelTone('LOW')).toBe('success');
    expect(levelTone('MEDIUM')).toBe('neutral');
    expect(levelTone('HIGH')).toBe('warning');
    expect(levelTone('CRITICAL')).toBe('danger');
    expect(levelTone(null)).toBe('neutral');
  });
});

describe('limitLabel', () => {
  it('names limits and exposure checks, keeping unknown codes as they are', () => {
    expect(limitLabel('STAKE_ABOVE_MAX')).toBe('Monto máximo');
    expect(limitLabel('EVENT_LIABILITY')).toBe('Exposición por evento');
    expect(limitLabel('NEW_CODE')).toBe('NEW_CODE');
  });
});

describe('reasonLabel', () => {
  it('describes every rejection reason in Spanish, without internal codes', () => {
    expect(reasonLabel('INSUFFICIENT_FUNDS')).toBe('Saldo insuficiente');
    expect(reasonLabel('STAKE_BELOW_MIN')).toBe('Monto menor al mínimo');
    expect(reasonLabel('GLOBAL_LIABILITY')).toBe('Exposición global al límite');
  });

  it('never shows an unknown code, nor anything for accepted bets', () => {
    expect(reasonLabel('SOMETHING_NEW')).toBe('Otro motivo');
    expect(reasonLabel(null)).toBe('—');
  });
});

describe('timingRows', () => {
  it('names each phase in Spanish, in execution order, with its share of the total', () => {
    const t = timingRows({
      writeMs: 1,
      lockMs: 6,
      configMs: 0.5,
      scoreMs: 1.5,
      limitsMs: 0.5,
      exposureMs: 0.5,
    });
    expect(t.total).toBe(10);
    expect(t.rows.map((r) => r.label)).toEqual([
      'Espera del lock del jugador',
      'Carga de reglas',
      'Score de riesgo',
      'Límites',
      'Reserva de exposición',
      'Escritura',
    ]);
    expect(t.rows[0]).toMatchObject({ ms: 6, pct: 60 });
  });

  it('skips phases that did not run (an early rejection never claims exposure)', () => {
    const t = timingRows({ lockMs: 2, configMs: 1, scoreMs: 1, writeMs: 1 });
    expect(t.rows.map((r) => r.phase)).toEqual(['lockMs', 'configMs', 'scoreMs', 'writeMs']);
    expect(t.total).toBe(5);
  });
});

describe('exposureRows', () => {
  it('shows player and house exposure before and after the bet against each cap', () => {
    const rows = exposureRows(
      {
        liability: '150.00',
        playerOpenLiability: '50.00',
        scopes: { 'event:E-1': '1000.00', 'market:E-1|1X2:HOME': '0.00', 'global:*': '25000.00' },
      },
      DEFAULT_RISK_CONFIG,
    );
    expect(rows).toEqual([
      { scope: 'Jugador', key: '', before: '50.00', after: '200.00', limit: '20000.00', pct: 1 },
      {
        scope: 'Evento',
        key: 'E-1',
        before: '1000.00',
        after: '1150.00',
        limit: '250000.00',
        pct: 0.46,
      },
      {
        scope: 'Mercado',
        key: 'E-1|1X2:HOME',
        before: '0.00',
        after: '150.00',
        limit: '100000.00',
        pct: 0.15,
      },
      {
        scope: 'Global',
        key: '',
        before: '25000.00',
        after: '25150.00',
        limit: '5000000.00',
        pct: 0.5,
      },
    ]);
  });

  it('keeps event, market, global order whatever order jsonb returns the keys in', () => {
    const rows = exposureRows(
      {
        liability: '1.00',
        playerOpenLiability: '0.00',
        scopes: { 'global:*': '0.00', 'event:E-1': '0.00', 'market:E-1|X': '0.00' },
      },
      DEFAULT_RISK_CONFIG,
    );
    expect(rows.map((r) => r.scope)).toEqual(['Jugador', 'Evento', 'Mercado', 'Global']);
  });

  it('copes with decisions saved without a snapshot (unknown player)', () => {
    expect(exposureRows({ liability: '10.00' }, DEFAULT_RISK_CONFIG)).toEqual([]);
  });
});
