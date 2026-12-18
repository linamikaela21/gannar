import { randomBytes, randomUUID } from 'node:crypto';
import {
  betResult,
  computePayout,
  formatMoney,
  isMoney,
  isOdds,
  parseMoney,
  parseOdds,
  type Selection,
} from '@gannar/core';
import { createPlayer, debit, getBalance, processSettlement, reserve, settle } from '@gannar/db';
import type pg from 'pg';

/**
 * Backend-for-frontend of the player demo. It never touches money directly: bets go through
 * the SAME transactional use cases the provider API uses (reserve → debit, settle → apply), so
 * the front exercises the real risk engine, limits, ledger and idempotency.
 */

/** Bad input or a state the player cannot act on (mapped to 4xx by the routes). */
export class PlayerError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
  ) {
    super(message);
  }
}

const CURRENCY = 'USD';
const DEMO_BALANCE = 100_000n; // 1000.00

export interface PlayerSummary {
  id: string;
  displayName: string;
  available: string;
  reserved: string;
}

export interface ActivityItem {
  reserveId: string;
  status: string;
  stake: string;
  potentialPayout: string;
  payout: string | null;
  reasonCode: string | null;
  reason: string | null;
  selections: Selection[];
  createdAt: string;
}

export interface PlayerView extends PlayerSummary {
  currency: string;
  activity: ActivityItem[];
}

export async function createDemoPlayer(
  pool: pg.Pool,
  displayName?: string,
): Promise<{ id: string }> {
  const id = `demo-${randomBytes(5).toString('hex')}`;
  await createPlayer(pool, {
    id,
    currency: CURRENCY,
    initialBalance: DEMO_BALANCE,
    displayName: displayName?.trim() || `Jugador ${id.slice(5, 9).toUpperCase()}`,
    profile: 'demo',
  });
  return { id };
}

interface PlayerRow {
  id: string;
  display_name: string | null;
  currency: string;
  available: string;
  reserved: string;
}

const summary = (r: PlayerRow): PlayerSummary => ({
  id: r.id,
  displayName: r.display_name ?? r.id,
  available: r.available,
  reserved: r.reserved,
});

export async function listPlayers(pool: pg.Pool, limit = 50): Promise<PlayerSummary[]> {
  const { rows } = await pool.query<PlayerRow>(
    `SELECT id, display_name, currency, available, reserved FROM players
      ORDER BY created_at DESC, id LIMIT $1`,
    [limit],
  );
  return rows.map(summary);
}

export async function getPlayerView(
  pool: pg.Pool,
  playerId: string,
  limit = 20,
): Promise<PlayerView> {
  const player = await pool.query<PlayerRow>(
    'SELECT id, display_name, currency, available, reserved FROM players WHERE id = $1',
    [playerId],
  );
  const row = player.rows[0];
  if (!row) throw new PlayerError('Jugador inexistente', 404);

  // The reason text lives in the decision; LATERAL picks the latest one per bet.
  const bets = await pool.query<{
    reserve_id: string;
    status: string;
    stake: string;
    potential_payout: string;
    payout: string | null;
    reason_code: string | null;
    reason: string | null;
    selections: Selection[];
    created_at: Date;
  }>(
    `SELECT b.reserve_id, b.status, b.stake, b.potential_payout, b.payout, b.reason_code,
            d.reason, b.selections, b.created_at
       FROM bets b
       LEFT JOIN LATERAL (
         SELECT reason FROM risk_decisions WHERE reserve_id = b.reserve_id ORDER BY id DESC LIMIT 1
       ) d ON true
      WHERE b.player_id = $1
      ORDER BY b.created_at DESC, b.reserve_id DESC
      LIMIT $2`,
    [playerId, limit],
  );
  return {
    ...summary(row),
    currency: row.currency,
    activity: bets.rows.map((b) => ({
      reserveId: b.reserve_id,
      status: b.status,
      stake: b.stake,
      potentialPayout: b.potential_payout,
      payout: b.payout,
      reasonCode: b.reason_code,
      reason: b.reason,
      selections: b.selections,
      createdAt: b.created_at.toISOString(),
    })),
  };
}

export interface PlaceBetInput {
  playerId: string;
  stake: string;
  selections: Selection[];
}

export interface PlaceBetResult {
  reserveId: string;
  status: 'ACCEPTED' | 'REJECTED';
  reasonCode?: string;
  reason?: string;
  available: string;
}

export async function placeBet(pool: pg.Pool, input: PlaceBetInput): Promise<PlaceBetResult> {
  if (!isMoney(input.stake) || parseMoney(input.stake) <= 0n) {
    throw new PlayerError('Monto inválido');
  }
  if (input.selections.length === 0) throw new PlayerError('El cupón está vacío');
  if (!input.selections.every((s) => isOdds(s.odds))) throw new PlayerError('Cuota inválida');

  const reserveId = `web-${randomUUID()}`;
  const stake = parseMoney(input.stake);
  const potentialPayout = computePayout(
    stake,
    input.selections.map((s) => parseOdds(s.odds)),
  );

  const reserved = await reserve(pool, {
    reserveId,
    playerId: input.playerId,
    currency: CURRENCY,
    stake: formatMoney(stake),
    potentialPayout: formatMoney(potentialPayout),
    selections: input.selections,
  });
  const body = reserved.body;
  if (reserved.httpStatus >= 400) {
    const detail = typeof body.message === 'string' ? body.message : body.error;
    throw new PlayerError(typeof detail === 'string' ? detail : 'Solicitud inválida');
  }

  if (body.status === 'ACCEPTED') {
    const debited = await debit(pool, {
      reserveId,
      playerId: input.playerId,
      amount: formatMoney(stake),
    });
    if (debited.httpStatus >= 300) {
      throw new PlayerError('No se pudo debitar la apuesta', 409);
    }
  }

  const balance = await getBalance(pool, input.playerId);
  return {
    reserveId,
    status: body.status === 'ACCEPTED' ? 'ACCEPTED' : 'REJECTED',
    ...(typeof body.reasonCode === 'string' ? { reasonCode: body.reasonCode } : {}),
    ...(typeof body.reason === 'string' ? { reason: body.reason } : {}),
    available: formatMoney(balance.available),
  };
}

/**
 * "Finishes" the matches of a debited bet: the result comes from the fixed match results, and
 * is sent through settle + processSettlement (the same path as a provider settle).
 */
export async function finishBet(
  pool: pg.Pool,
  input: { playerId: string; reserveId: string },
): Promise<{ status: string; payout: string }> {
  const { rows } = await pool.query<{
    player_id: string;
    status: string;
    potential_payout: string;
    selections: Selection[];
  }>('SELECT player_id, status, potential_payout, selections FROM bets WHERE reserve_id = $1', [
    input.reserveId,
  ]);
  const bet = rows[0];
  if (bet?.player_id !== input.playerId) throw new PlayerError('Apuesta inexistente', 404);
  if (bet.status.startsWith('SETTLED_')) {
    return {
      status: bet.status,
      payout: bet.status === 'SETTLED_WON' ? bet.potential_payout : '0.00',
    };
  }
  if (bet.status !== 'DEBITED') throw new PlayerError('La apuesta no está abierta', 409);

  const result = betResult(bet.selections);
  const payout = result === 'WON' ? bet.potential_payout : '0.00';
  const stored = await settle(pool, {
    reserveId: input.reserveId,
    playerId: input.playerId,
    result,
    ...(result === 'WON' ? { payout } : {}),
  });
  if (stored.httpStatus >= 400) {
    throw new PlayerError('No se pudo liquidar la apuesta', 409);
  }
  await processSettlement(pool, input.reserveId);
  return { status: `SETTLED_${result}`, payout };
}

/** Runs a BFF call and maps it to JSON: PlayerError → its 4xx, anything else → 503 (logged). */
export async function playerJson(
  work: () => Promise<unknown>,
  log: (e: Record<string, unknown>) => void,
): Promise<Response> {
  try {
    return Response.json(await work());
  } catch (err) {
    if (err instanceof PlayerError) {
      return Response.json({ error: err.message }, { status: err.status });
    }
    log({ level: 'error', msg: 'player bff failed', error: String(err) });
    return Response.json({ error: 'Servicio no disponible, reintentá' }, { status: 503 });
  }
}

/** Parses a JSON body, turning malformed input into a 400 PlayerError. */
export async function readJson<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new PlayerError('JSON inválido');
  }
}
