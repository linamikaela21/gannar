import { randomInt } from 'node:crypto';
import {
  betResult,
  type DemoMarket,
  type DemoSchedule,
  drawOutcome,
  findMatch,
  type MatchOutcome,
  type ScheduledMatch,
  scheduledMatch,
  type Selection,
  slotsToOpen,
} from '@gannar/core';
import type pg from 'pg';
import { withTransaction } from './tx';
import { settle } from './usecases/settle';

/**
 * Scheduled matches of the player demo (see `@gannar/core` demo-schedule). Matches end for
 * everyone at the same time: `settleDemoMatches` draws each ended match's result once and sends
 * every open demo bet through the provider settle path, so the worker pays it like any other.
 */
export type DemoMatchRow = ScheduledMatch & { outcome: MatchOutcome | null };

/** Result of an ended match: a CSPRNG draw weighted by the pre-match odds. */
export type DrawResult = (match: { eventId: string; markets: DemoMarket[] }) => MatchOutcome;

const randomDraw: DrawResult = (m) => drawOutcome(m, randomInt(1_000_000) / 1_000_000);

/** Creates the matches that kick off within the lead time. Same rows from every caller. */
export async function ensureDemoSchedule(
  pool: pg.Pool,
  now: Date,
  schedule: DemoSchedule,
): Promise<void> {
  const matches = slotsToOpen(now, schedule).map((k) => scheduledMatch(k, schedule));
  if (matches.length === 0) return;
  await pool.query(
    `INSERT INTO demo_matches (event_id, home, away, starts_at, ends_at, markets, live_markets)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::timestamptz[],
                          $5::timestamptz[], $6::jsonb[], $7::jsonb[])
     ON CONFLICT (event_id) DO NOTHING`,
    [
      matches.map((m) => m.eventId),
      matches.map((m) => m.home),
      matches.map((m) => m.away),
      matches.map((m) => m.startsAt),
      matches.map((m) => m.endsAt),
      matches.map((m) => JSON.stringify(m.markets)),
      matches.map((m) => JSON.stringify(m.liveMarkets)),
    ],
  );
}

interface MatchDbRow {
  event_id: string;
  home: string;
  away: string;
  starts_at: Date;
  ends_at: Date;
  markets: DemoMarket[];
  live_markets: DemoMarket[];
  outcome: MatchOutcome | null;
}

const toMatch = (r: MatchDbRow): DemoMatchRow => ({
  eventId: r.event_id,
  home: r.home,
  away: r.away,
  startsAt: r.starts_at,
  endsAt: r.ends_at,
  markets: r.markets,
  liveMarkets: r.live_markets,
  outcome: r.outcome,
});

const COLUMNS = 'event_id, home, away, starts_at, ends_at, markets, live_markets, outcome';

/** Upcoming and live matches, plus those that ended less than `keepFinishedSec` ago. */
export async function listDemoMatches(
  pool: pg.Pool,
  now: Date,
  keepFinishedSec: number,
): Promise<DemoMatchRow[]> {
  const { rows } = await pool.query<MatchDbRow>(
    `SELECT ${COLUMNS} FROM demo_matches
      WHERE ends_at > $1::timestamptz - make_interval(secs => $2)
      ORDER BY starts_at, event_id`,
    [now, keepFinishedSec],
  );
  return rows.map(toMatch);
}

/** The scheduled matches with these ids (unknown ids are left out). */
export async function getDemoMatches(
  pool: pg.Pool,
  eventIds: readonly string[],
): Promise<Map<string, DemoMatchRow>> {
  const { rows } = await pool.query<MatchDbRow>(
    `SELECT ${COLUMNS} FROM demo_matches WHERE event_id = ANY($1::text[])`,
    [[...new Set(eventIds)]],
  );
  return new Map(rows.map((r) => [r.event_id, toMatch(r)]));
}

/** Draws and stores the result of matches that have ended. Each one is drawn exactly once. */
async function finishEndedMatches(
  pool: pg.Pool,
  now: Date,
  draw: DrawResult,
  limit: number,
): Promise<number> {
  return withTransaction(pool, async (client) => {
    // SKIP LOCKED: concurrent callers finish disjoint matches; a locked one is someone else's.
    const { rows } = await client.query<{ event_id: string; markets: DemoMarket[] }>(
      `SELECT event_id, markets FROM demo_matches
        WHERE outcome IS NULL AND ends_at <= $1
        ORDER BY ends_at LIMIT $2
        FOR UPDATE SKIP LOCKED`,
      [now, limit],
    );
    if (rows.length === 0) return 0;
    await client.query(
      `UPDATE demo_matches m SET outcome = d.outcome, finished_at = now()
         FROM unnest($1::text[], $2::text[]) AS d(event_id, outcome)
        WHERE m.event_id = d.event_id AND m.outcome IS NULL`,
      [
        rows.map((r) => r.event_id),
        rows.map((r) => draw({ eventId: r.event_id, markets: r.markets })),
      ],
    );
    return rows.length;
  });
}

/**
 * Results of the per-load matches used before the schedule existed (`ev-<seed>-<i>`): the
 * stored one, or a new draw stored now (concurrent callers agree through ON CONFLICT).
 */
async function legacyResults(
  pool: pg.Pool,
  eventIds: readonly string[],
  draw: DrawResult,
): Promise<Map<string, MatchOutcome>> {
  const known = eventIds.flatMap((id) => {
    const m = findMatch(id);
    return m ? [{ id, outcome: draw({ eventId: id, markets: m.markets }) }] : [];
  });
  if (known.length === 0) return new Map();
  await pool.query(
    `INSERT INTO demo_event_results (event_id, outcome)
     SELECT * FROM unnest($1::text[], $2::text[]) ON CONFLICT (event_id) DO NOTHING`,
    [known.map((k) => k.id), known.map((k) => k.outcome)],
  );
  const { rows } = await pool.query<{ event_id: string; outcome: MatchOutcome }>(
    'SELECT event_id, outcome FROM demo_event_results WHERE event_id = ANY($1::text[])',
    [known.map((k) => k.id)],
  );
  return new Map(rows.map((r) => [r.event_id, r.outcome]));
}

/**
 * Finishes the matches that have ended, then settles every open demo bet whose matches have all
 * ended. Safe to run from any number of instances at once: the result is drawn once per match
 * and `settle` is idempotent per bet, so a bet is never paid twice.
 */
export async function settleDemoMatches(
  pool: pg.Pool,
  now: Date,
  opts: { draw?: DrawResult; limit?: number } = {},
): Promise<{ finished: number; settled: number }> {
  const draw = opts.draw ?? randomDraw;
  const limit = opts.limit ?? 200;
  const finished = await finishEndedMatches(pool, now, draw, limit);

  // Open demo bets with no match still to be played (events with no row: old per-load ones).
  const { rows: bets } = await pool.query<{
    reserve_id: string;
    player_id: string;
    potential_payout: string;
    selections: Selection[];
  }>(
    `SELECT b.reserve_id, b.player_id, b.potential_payout, b.selections
       FROM bets b
      WHERE b.status = 'DEBITED' AND b.reserve_id LIKE 'web-%'
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(b.selections) s
            JOIN demo_matches m ON m.event_id = s->>'eventId'
           WHERE m.outcome IS NULL)
        AND NOT EXISTS (SELECT 1 FROM settlement_inbox i WHERE i.reserve_id = b.reserve_id)
      ORDER BY b.created_at
      LIMIT $1`,
    [limit],
  );
  if (bets.length === 0) return { finished, settled: 0 };

  const eventIds = [...new Set(bets.flatMap((b) => b.selections.map((s) => s.eventId)))];
  const scheduled = await getDemoMatches(pool, eventIds);
  const results = new Map<string, MatchOutcome>();
  for (const [id, m] of scheduled) if (m.outcome) results.set(id, m.outcome);
  const legacy = await legacyResults(
    pool,
    eventIds.filter((id) => !scheduled.has(id)),
    draw,
  );
  for (const [id, o] of legacy) results.set(id, o);

  let settled = 0;
  for (const b of bets) {
    if (!b.selections.every((s) => results.has(s.eventId))) continue; // not a demo event
    const result = betResult(b.selections, (id) => results.get(id) ?? 'HOME');
    const stored = await settle(pool, {
      reserveId: b.reserve_id,
      playerId: b.player_id,
      result,
      ...(result === 'WON' ? { payout: b.potential_payout } : {}),
    });
    if (stored.httpStatus < 400) settled++;
  }
  return { finished, settled };
}
