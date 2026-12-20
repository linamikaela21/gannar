-- Player demo: scheduled matches. Each one is offered before kick-off (pre-match markets), is
-- live for a few minutes (live markets only) and then ends for everyone at the same time: the
-- worker draws its result once and settles every open demo bet on it. Rows are created on
-- demand for the upcoming slots (same content from every instance, ON CONFLICT DO NOTHING).
-- Bets left open on the earlier per-load matches (`ev-…`) settle against demo_event_results.
CREATE TABLE demo_matches (
  event_id     text PRIMARY KEY,
  home         text NOT NULL,
  away         text NOT NULL,
  starts_at    timestamptz NOT NULL,
  ends_at      timestamptz NOT NULL CHECK (ends_at > starts_at),
  markets      jsonb NOT NULL,
  live_markets jsonb NOT NULL,
  outcome      text CHECK (outcome IN ('HOME', 'DRAW', 'AWAY')),
  finished_at  timestamptz
);
CREATE INDEX demo_matches_starts_idx ON demo_matches (starts_at);
CREATE INDEX demo_matches_due_idx ON demo_matches (ends_at) WHERE outcome IS NULL;
-- Open demo bets (the BFF creates them as `web-…`), so the worker finds them without a scan.
CREATE INDEX bets_demo_open_idx ON bets (created_at)
  WHERE status = 'DEBITED' AND reserve_id LIKE 'web-%';
