import { describe, expect, it } from 'vitest';
import { levelTone, limitLabel, reasonLabel, signalRows } from './labels';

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
