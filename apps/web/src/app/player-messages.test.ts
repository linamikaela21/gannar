import { describe, expect, it } from 'vitest';
import { rejectionMessage } from './player-messages';

describe('rejectionMessage', () => {
  it('explains a rejection in player language, without internal codes or numbers', () => {
    const text = rejectionMessage('INSUFFICIENT_FUNDS');
    expect(text).toBe('No tenés saldo suficiente para este monto.');
  });

  it.each([
    'STAKE_ABOVE_MAX',
    'STAKE_BELOW_MIN',
    'PAYOUT_ABOVE_MAX',
    'ODDS_ABOVE_MAX',
    'PLAYER_LIABILITY',
    'EVENT_LIABILITY',
    'MARKET_LIABILITY',
    'GLOBAL_LIABILITY',
    'RISK_LEVEL_BLOCKED',
    'LIVE_BLOCKED',
  ])('has a specific message for %s', (code) => {
    const text = rejectionMessage(code);
    expect(text).not.toContain(code);
    expect(text).not.toBe(rejectionMessage(undefined));
  });

  it('falls back to a generic message for unknown or missing codes', () => {
    expect(rejectionMessage('SOMETHING_NEW')).toBe(
      'No pudimos aceptar esta apuesta. Probá con otro monto o selección.',
    );
    expect(rejectionMessage(undefined)).toBe(rejectionMessage('SOMETHING_NEW'));
  });
});
