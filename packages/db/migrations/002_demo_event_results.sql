-- Player demo: the result of a demo match is drawn at random by the server the first time a bet
-- on it is finished, and stored here so every bet on the event settles against the same result
-- and the result cannot be predicted from the event id. Once a row exists the match is over and
-- the demo refuses new bets on it.
CREATE TABLE demo_event_results (
  event_id   text PRIMARY KEY,
  outcome    text NOT NULL CHECK (outcome IN ('HOME', 'DRAW', 'AWAY')),
  decided_at timestamptz NOT NULL DEFAULT now()
);
