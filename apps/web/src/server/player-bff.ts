import { randomBytes, randomUUID } from 'node:crypto';
import {
  computePayout,
  type DemoMarket,
  type DemoOfferRefusal,
  type DemoSchedule,
  formatMoney,
  isMoney,
  type MatchOutcome,
  type MatchState,
  matchState,
  parseMoney,
  parseOdds,
  resolveDemoOffer,
  type Selection,
} from '@gannar/core';
import {
  createPlayer,
  debit,
  ensureDemoSchedule,
  getBalance,
  getDemoMatches,
  listDemoMatches,
  reserve,
} from '@gannar/db';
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

/** The given players (the ones this browser owns), newest first. */
export async function listPlayers(pool: pg.Pool, ids: readonly string[]): Promise<PlayerSummary[]> {
  if (ids.length === 0) return [];
  const { rows } = await pool.query<PlayerRow>(
    `SELECT id, display_name, currency, available, reserved FROM players
      WHERE id = ANY($1::text[])
      ORDER BY created_at DESC, id`,
    [ids],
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

export interface DemoMatchView {
  eventId: string;
  home: string;
  away: string;
  startsAt: string;
  endsAt: string;
  state: MatchState;
  /** Markets open right now: pre-match before kick-off, live while live, none once ended. */
  markets: DemoMarket[];
  isLive: boolean;
  /** Drawn by the worker once the match has ended. */
  outcome: MatchOutcome | null;
}

/**
 * The demo's matches at `now` (server clock), opening the upcoming ones first. `due` is true
 * when a match has ended but has no result yet: the caller should run the worker soon.
 */
export async function listMatches(
  pool: pg.Pool,
  now: Date,
  schedule: DemoSchedule,
): Promise<{ now: string; due: boolean; matches: DemoMatchView[] }> {
  await ensureDemoSchedule(pool, now, schedule);
  // Finished matches stay listed, with their result, for two slots (2 min by default).
  const rows = await listDemoMatches(pool, now, 2 * schedule.slotSec);
  const matches = rows.map((m): DemoMatchView => {
    const state = matchState(m, now);
    return {
      eventId: m.eventId,
      home: m.home,
      away: m.away,
      startsAt: m.startsAt.toISOString(),
      endsAt: m.endsAt.toISOString(),
      state,
      markets: state === 'UPCOMING' ? m.markets : state === 'LIVE' ? m.liveMarkets : [],
      isLive: state === 'LIVE',
      outcome: m.outcome,
    };
  });
  return {
    now: now.toISOString(),
    due: matches.some((m) => m.state === 'FINISHED' && m.outcome === null),
    matches,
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

export async function placeBet(
  pool: pg.Pool,
  input: PlaceBetInput,
  now: Date,
): Promise<PlaceBetResult> {
  if (!isMoney(input.stake) || parseMoney(input.stake) <= 0n) {
    throw new PlayerError('Monto inválido');
  }
  if (input.selections.length === 0) throw new PlayerError('El cupón está vacío');
  const selections = await resolveSelections(pool, input.selections, now);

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

const REFUSAL: Record<DemoOfferRefusal, [string, 400 | 409]> = {
  NOT_OFFERED: ['Mercado inexistente', 400],
  PREMATCH_CLOSED: ['El partido ya empezó: apostá en los mercados en vivo', 409],
  NOT_STARTED: ['El partido todavía no empezó', 409],
  FINISHED: ['El partido ya terminó', 409],
};
const refused = (reason: DemoOfferRefusal) => new PlayerError(...REFUSAL[reason]);

/**
 * Maps each selection to the server offer at `now` (odds and live flag from the server, never
 * the client). Not offered → 400; offered but closed at this time → 409.
 */
async function resolveSelections(
  pool: pg.Pool,
  input: readonly Partial<Selection>[],
  now: Date,
): Promise<Selection[]> {
  const ids = input.flatMap((s) => (typeof s.eventId === 'string' ? [s.eventId] : []));
  const matches = await getDemoMatches(pool, ids);
  return input.map((s) => {
    const match = typeof s.eventId === 'string' ? matches.get(s.eventId) : undefined;
    if (!match || typeof s.market !== 'string') throw refused('NOT_OFFERED');
    const r = resolveDemoOffer(match, s.market, now);
    if (!r.ok) throw refused(r.reason);
    return r.offer;
  });
}

/** Parses a JSON body, turning malformed input into a 400 PlayerError. */
export async function readJson<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new PlayerError('JSON inválido');
  }
}
