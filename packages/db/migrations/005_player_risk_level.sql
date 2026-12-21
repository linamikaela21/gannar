-- Persistent player risk level. `last_level` describes only the last request; `risk_level` is
-- the player's own level: it rises at once with a riskier request and drops one step only
-- after `playerLevelDecaySec` without requests at that level. An ADMIN can override it (up or
-- down); the override wins until cleared, and every change is audited (append-only).
ALTER TABLE players
  ADD COLUMN risk_level text CHECK (risk_level IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  ADD COLUMN risk_level_since timestamptz,
  ADD COLUMN risk_level_override text
    CHECK (risk_level_override IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL'));

-- Admin area: players whose manual level is in force (few rows).
CREATE INDEX players_level_override_idx ON players (id) WHERE risk_level_override IS NOT NULL;

UPDATE players SET risk_level = last_level, risk_level_since = updated_at
 WHERE last_level IS NOT NULL;

CREATE TABLE player_level_changes (
  id             bigserial PRIMARY KEY,
  player_id      text NOT NULL REFERENCES players(id),
  -- NULL: override cleared, back to the automatic level
  level          text CHECK (level IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  reason         text NOT NULL CHECK (btrim(reason) <> ''),
  changed_by     text NOT NULL,
  changed_by_id  text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX player_level_changes_player_idx ON player_level_changes (player_id, id DESC);
CREATE TRIGGER player_level_changes_no_update BEFORE UPDATE OR DELETE ON player_level_changes
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER player_level_changes_no_truncate BEFORE TRUNCATE ON player_level_changes
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();

-- Level of the player (after any override) used to cap each decision.
ALTER TABLE risk_decisions ADD COLUMN player_level text;

-- Stable author identity for rule changes (Auth0 subject); the display name can change.
ALTER TABLE risk_config_versions ADD COLUMN changed_by_id text;
