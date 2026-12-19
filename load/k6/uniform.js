// Baseline: uniform traffic (no hot player, no large bets, no retries). Isolates the cost of
// one reserve decision from contention effects.
import { createPlayers, decided, provider, reserveBody, uid } from './lib.js';

export const options = {
  setupTimeout: '120s',
  scenarios: {
    uniform: {
      executor: 'constant-arrival-rate',
      rate: Number(__ENV.RATE || 300),
      timeUnit: '1s',
      duration: __ENV.DURATION || '30s',
      preAllocatedVUs: 300,
      maxVUs: 2000,
    },
  },
  thresholds: {
    'http_req_failed{op:reserve}': ['rate<0.01'],
    'http_req_duration{op:reserve}': ['p(95)<300', 'p(99)<300'],
  },
};

export function setup() {
  return { players: createPlayers(500) };
}

export default function ({ players }) {
  const p = players[Math.floor(Math.random() * players.length)];
  const ev = `U-${Math.floor(Math.random() * 50)}`;
  decided(
    provider('reserve', reserveBody(uid('U'), p, 1 + Math.random() * 5, 1.5 + Math.random(), ev)),
  );
}
