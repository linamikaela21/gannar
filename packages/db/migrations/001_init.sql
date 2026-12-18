-- GANNAR wallet + risk schema. Money is NUMERIC(18,2); never float.

CREATE OR REPLACE FUNCTION reject_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

-- Players and their wallet ------------------------------------------------------------
CREATE TABLE players (
  id                 text PRIMARY KEY,
  currency           char(3) NOT NULL,
  display_name       text,
  profile            text,
  available          numeric(18,2) NOT NULL DEFAULT 0 CHECK (available >= 0),
  reserved           numeric(18,2) NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  open_liability     numeric(18,2) NOT NULL DEFAULT 0 CHECK (open_liability >= 0),
  -- behaviour counters, updated under the player row lock (no scans on the hot path)
  requests_analyzed  bigint  NOT NULL DEFAULT 0,
  accepted_count     bigint  NOT NULL DEFAULT 0,
  rejected_count     bigint  NOT NULL DEFAULT 0,
  window_started_at  timestamptz,
  window_count       integer NOT NULL DEFAULT 0,
  stake_ewma         numeric(18,2),
  last_score         integer,
  last_level         text,
  last_signals       jsonb,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

-- Bets (one row per reserveId, including rejected ones) -----------------------------
CREATE TABLE bets (
  reserve_id        text PRIMARY KEY,
  player_id         text NOT NULL REFERENCES players(id),
  currency          char(3) NOT NULL,
  stake             numeric(18,2) NOT NULL CHECK (stake > 0),
  potential_payout  numeric(18,2) NOT NULL CHECK (potential_payout > 0),
  liability         numeric(18,2) NOT NULL CHECK (liability >= 0),
  status            text NOT NULL CHECK (status IN
                      ('RESERVED','DEBITED','SETTLED_WON','SETTLED_LOST','CANCELLED','REJECTED')),
  selections        jsonb NOT NULL,
  exposure_claims   jsonb NOT NULL DEFAULT '[]',
  payout            numeric(18,2),
  reason_code       text,
  expires_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bets_player_idx  ON bets (player_id, created_at DESC);
CREATE INDEX bets_expiry_idx  ON bets (expires_at) WHERE status = 'RESERVED';

-- Immutable ledger -------------------------------------------------------------------
CREATE TABLE ledger_entries (
  id               bigserial PRIMARY KEY,
  player_id        text NOT NULL REFERENCES players(id),
  reserve_id       text,
  kind             text NOT NULL CHECK (kind IN
                     ('DEPOSIT','RESERVE','RESERVE_RELEASE','DEBIT','REFUND','PAYOUT','SETTLE_LOSS')),
  amount           numeric(18,2) NOT NULL CHECK (amount >= 0),
  available_after  numeric(18,2) NOT NULL,
  reserved_after   numeric(18,2) NOT NULL,
  idempotency_key  text NOT NULL UNIQUE,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ledger_player_idx  ON ledger_entries (player_id, id);
CREATE INDEX ledger_reserve_idx ON ledger_entries (reserve_id);
CREATE TRIGGER ledger_no_update BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER ledger_no_truncate BEFORE TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();

-- Strict idempotency for provider operations ------------------------------------------
CREATE TABLE idempotency_keys (
  key           text PRIMARY KEY,               -- e.g. reserve:R-1, debit:R-1
  operation     text NOT NULL,
  reserve_id    text NOT NULL,
  payload_hash  text NOT NULL,
  status        text NOT NULL DEFAULT 'COMPLETED',
  http_status   integer NOT NULL,
  response      jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Sharded exposure counters (event, market, global). Caps come from the live config. --
CREATE TABLE exposure_shards (
  scope      text NOT NULL CHECK (scope IN ('event','market','global')),
  scope_key  text NOT NULL,
  shard      smallint NOT NULL,
  used       numeric(18,2) NOT NULL DEFAULT 0 CHECK (used >= 0),
  PRIMARY KEY (scope, scope_key, shard)
);

-- Versioned risk configuration (append-only = change history) ------------------------
CREATE TABLE risk_config_versions (
  version     integer PRIMARY KEY,
  config      jsonb NOT NULL,
  changed_by  text NOT NULL,
  reason      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER risk_config_no_update BEFORE UPDATE OR DELETE ON risk_config_versions
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER risk_config_no_truncate BEFORE TRUNCATE ON risk_config_versions
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();

-- Explainable decisions ---------------------------------------------------------------
CREATE TABLE risk_decisions (
  id              bigserial PRIMARY KEY,
  reserve_id      text NOT NULL,
  player_id       text NOT NULL,
  outcome         text NOT NULL CHECK (outcome IN ('ACCEPTED','REJECTED')),
  reason_code     text,
  reason          text,
  score           integer,
  level           text,
  signals         jsonb NOT NULL DEFAULT '{}',
  limits          jsonb NOT NULL DEFAULT '[]',
  exposure        jsonb NOT NULL DEFAULT '{}',
  config_version  integer NOT NULL,
  timings         jsonb NOT NULL DEFAULT '{}',
  latency_ms      numeric(10,3),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX decisions_created_idx ON risk_decisions (created_at DESC, id DESC);
CREATE INDEX decisions_player_idx  ON risk_decisions (player_id, id DESC);
CREATE INDEX decisions_reserve_idx ON risk_decisions (reserve_id);

-- Durable settlement inbox --------------------------------------------------------------
CREATE TABLE settlement_inbox (
  id               bigserial PRIMARY KEY,
  reserve_id       text NOT NULL UNIQUE,
  player_id        text NOT NULL,
  result           text NOT NULL CHECK (result IN ('WON','LOST')),
  payout           numeric(18,2) NOT NULL DEFAULT 0 CHECK (payout >= 0),
  status           text NOT NULL DEFAULT 'PENDING' CHECK (status IN
                     ('PENDING','WAITING_DEBIT','DONE','FAILED','DISCARDED')),
  attempts         integer NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  lease_owner      text,
  lease_until      timestamptz,
  last_error       text,
  received_at      timestamptz NOT NULL DEFAULT now(),
  processed_at     timestamptz
);
CREATE INDEX inbox_due_idx ON settlement_inbox (next_attempt_at)
  WHERE status IN ('PENDING','WAITING_DEBIT');

-- Cancel received before its reserve ----------------------------------------------------
CREATE TABLE cancel_tombstones (
  reserve_id  text PRIMARY KEY,
  player_id   text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
