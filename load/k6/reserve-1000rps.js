// Main load: 1,000 reserve decisions per second, mixing the hard cases of the brief.
//  - 80% normal traffic spread over 300 players and 20 events
//  - 10% one hot player (same wallet row under contention)
//  - 5% provider retries: the same reserve sent twice must get the same answer
//  - 5% large bets on one event, so the event exposure limit is reached during the run
// 20% of accepted bets are then debited.
import { check } from 'k6';
import { Counter } from 'k6/metrics';
import { createPlayers, decided, provider, reserveBody, uid } from './lib.js';

const RATE = Number(__ENV.RATE || 1000);
const accepted = new Counter('bets_accepted');
const rejected = new Counter('bets_rejected');
const replayMismatch = new Counter('retry_mismatch');

export const options = {
  setupTimeout: '120s',
  scenarios: {
    reserve: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: __ENV.DURATION || '60s',
      preAllocatedVUs: 400,
      maxVUs: 2000,
    },
  },
  thresholds: {
    'http_req_failed{op:reserve}': ['rate<0.01'],
    'http_req_duration{op:reserve}': ['p(95)<300', 'p(99)<800'],
    retry_mismatch: ['count==0'],
  },
};

export function setup() {
  return { players: createPlayers(300) };
}

export default function ({ players }) {
  const roll = Math.random();
  const reserveId = uid('L');
  let body;
  if (roll < 0.1) {
    body = reserveBody(reserveId, players[0], 1 + Math.random() * 4, 1.8, 'E-HOT-PLAYER');
  } else if (roll < 0.15) {
    body = reserveBody(reserveId, players[1 + Math.floor(Math.random() * 299)], 2, 2.1, 'E-RETRY');
  } else if (roll < 0.2) {
    body = reserveBody(reserveId, players[Math.floor(Math.random() * 300)], 400, 10, 'E-BIG-FINAL');
  } else {
    const p = players[Math.floor(Math.random() * 300)];
    const ev = `E-${Math.floor(Math.random() * 20)}`;
    body = reserveBody(
      reserveId,
      p,
      1 + Math.random() * 20,
      1.3 + Math.random() * 3,
      ev,
      Math.random() < 0.3,
    );
  }

  const res = provider('reserve', body);
  decided(res);
  if (res.status !== 200) return;
  const status = res.json('status');
  if (status === 'ACCEPTED') accepted.add(1);
  else rejected.add(1);

  if (roll >= 0.1 && roll < 0.15) {
    const again = provider('reserve', body);
    const same =
      again.status === 200 &&
      again.json('status') === status &&
      again.json('decisionId') === res.json('decisionId') &&
      again.headers['Idempotent-Replayed'] === 'true';
    if (!same) replayMismatch.add(1);
    check(again, { 'retry returns the original answer': () => same });
  }

  if (status === 'ACCEPTED' && Math.random() < 0.2) {
    const d = provider('debit', { reserveId, playerId: body.playerId, amount: body.stake });
    check(d, { 'debit ok': (r) => r.status === 200 });
  }
}
