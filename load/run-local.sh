#!/usr/bin/env bash
# Runs one k6 scenario against the local production-like stack and checks consistency after it.
#   docker compose --profile stack up -d --build
#   bash load/run-local.sh reserve-1000rps          # or settle-burst
#   RATE=250 LABEL=250rps bash load/run-local.sh uniform  # env overrides; LABEL names the output
#   CHAOS=1 bash load/run-local.sh reserve-1000rps  # kills a web replica and the worker mid-run
set -euo pipefail
export MSYS_NO_PATHCONV=1
SCENARIO=${1:?scenario name, e.g. reserve-1000rps}
TAG=${LABEL:+-$LABEL}${CHAOS:+-chaos}
OUT="load/results/local-${SCENARIO}${TAG}"
ROOT=$(pwd -W 2>/dev/null || pwd)
mkdir -p load/results
since=$(date -u +%FT%TZ)
psql_load() { docker compose exec -T db psql -U gannar -d gannar_load -tA -c "$1"; }

if [ -n "${CHAOS:-}" ]; then
  (
    sleep 20; echo ">>> chaos: kill one web replica"; docker kill gannar-web-2 >/dev/null
    sleep 10; echo ">>> chaos: kill the worker";      docker compose kill worker >/dev/null
    sleep 10; echo ">>> chaos: restart them";         docker start gannar-web-2 >/dev/null; docker compose start worker >/dev/null
  ) &
fi

docker run --rm --network gannar_default -v "$ROOT/load:/load" \
  -e BASE_URL=http://lb -e RATE -e DURATION \
  grafana/k6:latest run --quiet --summary-trend-stats "avg,min,med,max,p(90),p(95),p(99)" \
  --summary-export "/load/${OUT#load/}.json" "/load/k6/${SCENARIO}.js" \
  | tee "${OUT}.txt" || echo "k6 thresholds failed (see ${OUT}.txt)"
wait

echo ">>> waiting for the worker to drain the settlement queue"
start=$(date +%s)
while :; do
  pending=$(psql_load "SELECT count(*) FROM settlement_inbox WHERE status IN ('PENDING','WAITING_DEBIT')")
  [ "$pending" = "0" ] && break
  [ $(( $(date +%s) - start )) -gt 300 ] && { echo "queue not drained: $pending"; break; }
  sleep 1
done
drain=$(( $(date +%s) - start ))

{
  echo "--- post-run checks ($(date -u +%FT%TZ)) ---"
  echo "queue drained ${drain}s after k6 finished"
  echo "bets by status:"; psql_load "SELECT status, count(*) FROM bets GROUP BY 1 ORDER BY 1"
  echo "settlements by status:"; psql_load "SELECT status, count(*) FROM settlement_inbox GROUP BY 1 ORDER BY 1"
  echo "settlements of this run (received | paid | first received -> last paid, seconds | paid per minute):"
  psql_load "SELECT count(*), count(processed_at),
      round(extract(epoch FROM max(processed_at) - min(received_at))::numeric, 1),
      round(count(processed_at) * 60 / NULLIF(extract(epoch FROM max(processed_at) - min(received_at)), 0))
    FROM settlement_inbox WHERE received_at >= '${since}'"
  echo "top rejection reasons:"; psql_load "SELECT reason_code, count(*) FROM risk_decisions WHERE outcome <> 'ACCEPTED' GROUP BY 1 ORDER BY 2 DESC LIMIT 6"
  echo "highest event exposure (limit 250000.00):"; psql_load "SELECT scope_key, SUM(used) FROM exposure_shards WHERE scope='event' GROUP BY 1 ORDER BY 2 DESC LIMIT 3"
  echo "negative balances:"; psql_load "SELECT count(*) FROM players WHERE available < 0 OR reserved < 0"
  echo "duplicate payouts:"; psql_load "SELECT count(*) FROM (SELECT reserve_id FROM ledger_entries WHERE kind='PAYOUT' GROUP BY 1 HAVING count(*) > 1) d"
  echo "verify:ledger:"
  DATABASE_URL=postgres://gannar:gannar@localhost:55432/gannar_load node --import tsx packages/db/src/cli/verify-ledger.ts
} | tee -a "${OUT}.txt"
