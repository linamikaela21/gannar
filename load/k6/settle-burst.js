// Settlement throughput (requirement: 20,000 results per minute, end to end over HTTP).
// setup() places and debits RATE x DURATION bets first; that phase is not measured. The
// measured phase then sends only the provider's results at RATE/s (default 350/s → 21,000 in
// 60 s). The provider gets a fast ACK; the worker pays them in the background, and the runner
// reports when the last one was paid.
import exec from 'k6/execution';
import http from 'k6/http';
import { check } from 'k6';
import { BASE_URL, HEADERS, createPlayers, provider, reserveBody } from './lib.js';

const RATE = Number(__ENV.RATE || 350);
const DURATION_SEC = parseInt(__ENV.DURATION || '60', 10);
const BETS = RATE * DURATION_SEC;
const PLAYERS = 400;
const PARALLEL = 100; // < PLAYERS: one batch never holds two bets of the same player

export const options = {
  setupTimeout: '20m',
  batch: PARALLEL,
  batchPerHost: PARALLEL,
  scenarios: {
    settle: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: `${DURATION_SEC}s`,
      preAllocatedVUs: 300,
      maxVUs: 1500,
    },
  },
  thresholds: {
    'http_req_failed{op:settle}': ['rate<0.01'],
    'http_req_duration{op:settle}': ['p(95)<300', 'p(99)<300'],
    'checks{check:settle accepted}': ['rate>0.99'],
  },
};

// Bet i belongs to player i % PLAYERS, so the settle phase can rebuild it from its index.
const betId = (run, i) => `S-${run}-${i}`;

function post(op, body) {
  return [
    'POST',
    `${BASE_URL}/api/provider/${op}`,
    JSON.stringify(body),
    { headers: HEADERS, tags: { op: `prepare-${op}` } },
  ];
}

// Sends one step for every pending index, retrying 429 PLAYER_BUSY until each one succeeds.
function prepareStep(op, indexes, bodyOf, ok) {
  let pending = indexes;
  for (let attempt = 0; pending.length > 0; attempt++) {
    if (attempt === 5) throw new Error(`${op}: ${pending.length} bets still failing`);
    const failed = [];
    for (let from = 0; from < pending.length; from += PARALLEL) {
      const chunk = pending.slice(from, from + PARALLEL);
      const res = http.batch(chunk.map((i) => post(op, bodyOf(i))));
      res.forEach((r, k) => {
        if (r.status === 429) failed.push(chunk[k]);
        else if (!ok(r)) throw new Error(`${op} ${chunk[k]}: ${r.status} ${r.body}`);
      });
    }
    pending = failed;
  }
}

export function setup() {
  const players = createPlayers(PLAYERS);
  const run = Date.now();
  const all = Array.from({ length: BETS }, (_, i) => i);
  const player = (i) => players[i % PLAYERS];
  prepareStep(
    'reserve',
    all,
    (i) => reserveBody(betId(run, i), player(i), 1, 2, `S-${i % 50}`),
    (r) => r.status === 200 && r.json('status') === 'ACCEPTED',
  );
  prepareStep(
    'debit',
    all,
    (i) => ({ reserveId: betId(run, i), playerId: player(i), amount: '1.00' }),
    (r) => r.status === 200,
  );
  console.log(`prepared ${BETS} debited bets for ${PLAYERS} players`);
  return { players, run };
}

export default function ({ players, run }) {
  const i = exec.scenario.iterationInTest;
  if (i >= BETS) return;
  const won = i % 2 === 0;
  const s = provider('settle', {
    reserveId: betId(run, i),
    playerId: players[i % PLAYERS],
    result: won ? 'WON' : 'LOST',
    ...(won ? { payout: '2.00' } : {}),
  });
  check(s, { 'settle accepted': (x) => x.status === 200 || x.status === 202 });
}
