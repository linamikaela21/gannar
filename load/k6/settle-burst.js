// Settlement throughput: each iteration places, debits and settles one bet (~350/s → 21,000
// settlements in 60 s). The provider gets a fast ACK; the worker pays them in the background.
// The runner measures how long the worker takes to drain the queue afterwards.
import { check } from 'k6';
import { createPlayers, provider, reserveBody, uid } from './lib.js';

export const options = {
  setupTimeout: '120s',
  scenarios: {
    settle: {
      executor: 'constant-arrival-rate',
      rate: Number(__ENV.RATE || 350),
      timeUnit: '1s',
      duration: __ENV.DURATION || '60s',
      preAllocatedVUs: 300,
      maxVUs: 1500,
    },
  },
  thresholds: {
    'http_req_failed{op:settle}': ['rate<0.01'],
    'http_req_duration{op:settle}': ['p(95)<300'],
  },
};

export function setup() {
  return { players: createPlayers(400) };
}

export default function ({ players }) {
  const reserveId = uid('S');
  const playerId = players[Math.floor(Math.random() * players.length)];
  const body = reserveBody(reserveId, playerId, 1, 2, `S-${Math.floor(Math.random() * 50)}`);
  const r = provider('reserve', body);
  if (r.status !== 200 || r.json('status') !== 'ACCEPTED') return;
  const d = provider('debit', { reserveId, playerId, amount: '1.00' });
  if (d.status !== 200) return;
  const won = Math.random() < 0.5;
  const s = provider('settle', {
    reserveId,
    playerId,
    result: won ? 'WON' : 'LOST',
    ...(won ? { payout: '2.00' } : {}),
  });
  check(s, { 'settle accepted': (x) => x.status === 200 || x.status === 202 });
}
