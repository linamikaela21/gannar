import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  betResult,
  computePayout,
  drawOutcome,
  findMatch,
  findOffer,
  formatMoney,
  isMoney,
  type MatchOutcome,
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
  /** Only `eventId` and `market` are used: odds and `isLive` always come from the server offer. */
  selections: Partial<Selection>[];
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
  const selections = resolveSelections(input.selections);
  const finished = await pool.query(
    'SELECT 1 FROM demo_event_results WHERE event_id = ANY($1::text[]) LIMIT 1',
    [selections.map((s) => s.eventId)],
  );
  if (finished.rowCount) throw new PlayerError('El partido ya terminó', 409);

  const reserveId = `web-${randomUUID()}`;
  const stake = parseMoney(input.stake);
  const potentialPayout = computePayout(
    stake,
    selections.map((s) => parseOdds(s.odds)),
  );

  const reserved = await reserve(pool, {
    reserveId,
    playerId: input.playerId,
    currency: CURRENCY,
    stake: formatMoney(stake),
    potentialPayout: formatMoney(potentialPayout),
    selections,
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

/** Maps each selection to the server offer; anything not offered is a 400. */
function resolveSelections(input: readonly Partial<Selection>[]): Selection[] {
  return input.map((s) => {
    const offer =
      typeof s.eventId === 'string' && typeof s.market === 'string'
        ? findOffer(s.eventId, s.market)
        : undefined;
    if (!offer) throw new PlayerError('Mercado inexistente');
    return offer;
  });
}

/**
 * The stored result of each event, drawing (with a CSPRNG, weighted by the offered odds) and
 * storing it for events that have none yet. Concurrent first finishes agree: ON CONFLICT keeps
 * the first row and both read it back.
 */
async function eventResults(
  pool: pg.Pool,
  eventIds: readonly string[],
): Promise<Map<string, MatchOutcome>> {
  const ids = [...new Set(eventIds)];
  const drawn = ids.map((id) => {
    const match = findMatch(id);
    if (!match) throw new PlayerError('Mercado inexistente');
    return drawOutcome(match, randomInt(1_000_000) / 1_000_000);
  });
  await pool.query(
    `INSERT INTO demo_event_results (event_id, outcome)
     SELECT * FROM unnest($1::text[], $2::text[]) ON CONFLICT (event_id) DO NOTHING`,
    [ids, drawn],
  );
  const { rows } = await pool.query<{ event_id: string; outcome: MatchOutcome }>(
    'SELECT event_id, outcome FROM demo_event_results WHERE event_id = ANY($1::text[])',
    [ids],
  );
  return new Map(rows.map((r) => [r.event_id, r.outcome]));
}

/**
 * "Finishes" the matches of a debited bet: the result is the stored (or newly drawn) result of
 * each event, sent through settle + processSettlement (the same path as a provider settle).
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

  const results = await eventResults(
    pool,
    bet.selections.map((s) => s.eventId),
  );
  const result = betResult(bet.selections, (id) => results.get(id) ?? 'HOME');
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
