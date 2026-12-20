/**
 * Player-facing text for a rejection. The reason code and the technical reason (with internal
 * amounts and limits) stay in the decision log and the back office; the player gets a clear,
 * actionable sentence.
 */
const MESSAGES: Record<string, string> = {
  INSUFFICIENT_FUNDS: 'No tenés saldo suficiente para este monto.',
  STAKE_ABOVE_MAX: 'El monto supera el máximo permitido para esta apuesta. Probá con uno menor.',
  STAKE_BELOW_MIN: 'El monto es menor al mínimo permitido.',
  PAYOUT_ABOVE_MAX: 'La ganancia posible supera el máximo permitido. Probá con un monto menor.',
  ODDS_ABOVE_MAX: 'La cuota elegida supera el máximo permitido.',
  PLAYER_LIABILITY: 'Alcanzaste el límite de apuestas abiertas. Esperá a que se liquiden algunas.',
  EVENT_LIABILITY: 'Este partido no admite más apuestas por ahora.',
  MARKET_LIABILITY: 'Este mercado no admite más apuestas por ahora.',
  GLOBAL_LIABILITY: 'No estamos aceptando apuestas en este momento. Probá más tarde.',
  RISK_LEVEL_BLOCKED: 'Por seguridad, no podemos aceptar esta apuesta en este momento.',
  LIVE_BLOCKED: 'Por ahora no aceptamos apuestas en vivo. Probá con un partido por empezar.',
};

const GENERIC = 'No pudimos aceptar esta apuesta. Probá con otro monto o selección.';

export function rejectionMessage(code: string | null | undefined): string {
  return (code && MESSAGES[code]) || GENERIC;
}
