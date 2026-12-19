-- Fixed-window request counters (player demo rate limiting). Kept in Postgres so the limit holds
-- across every web instance; old windows are pruned by hitRateLimit.
CREATE TABLE rate_limits (
  bucket       text        NOT NULL,
  window_start timestamptz NOT NULL,
  hits         integer     NOT NULL,
  PRIMARY KEY (bucket, window_start)
);
