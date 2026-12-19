// Smoke load: reserve + debit at a constant rate against one demo player.
// BASE_URL, PROVIDER_API_KEY, RATE (req/s) and DURATION come from the environment.
import http from 'k6/http';
import { check } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const HEADERS = { 'content-type': 'application/json', 'x-api-key': __ENV.PROVIDER_API_KEY || '' };

export const options = {
  scenarios: {
    smoke: {
      executor: 'constant-arrival-rate',
      rate: Number(__ENV.RATE || 10),
      timeUnit: '1s',
      duration: __ENV.DURATION || '30s',
      preAllocatedVUs: 20,
      maxVUs: 200,
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{op:reserve}': ['p(95)<500', 'p(99)<800'],
  },
};

export function setup() {
  const res = http.post(
    `${BASE_URL}/api/player/players`,
    JSON.stringify({ displayName: 'k6 smoke' }),
    {
      // The provider key lifts the per-IP limit on demo player creation.
      headers: {
        'content-type': 'application/json',
        'x-api-key': __ENV.PROVIDER_API_KEY || 'load-test-key',
      },
    },
  );
  check(res, { 'player created': (r) => r.status === 200 || r.status === 201 });
  return { playerId: res.json('id') };
}

export default function (data) {
  const reserveId = `k6-${__VU}-${__ITER}-${Date.now()}`;
  const reserve = http.post(
    `${BASE_URL}/api/provider/reserve`,
    JSON.stringify({
      reserveId,
      playerId: data.playerId,
      currency: 'USD',
      stake: '1.00',
      potentialPayout: '2.00',
      selections: [
        { eventId: 'K6-E1', market: 'Ganador del partido', odds: '2.00', isLive: false },
      ],
    }),
    { headers: HEADERS, tags: { op: 'reserve' } },
  );
  check(reserve, { 'reserve answered': (r) => r.status === 200 });
  if (reserve.status === 200 && reserve.json('status') === 'ACCEPTED') {
    const debit = http.post(
      `${BASE_URL}/api/provider/debit`,
      JSON.stringify({ reserveId, playerId: data.playerId, amount: '1.00' }),
      {
        headers: HEADERS,
        tags: { op: 'debit' },
      },
    );
    check(debit, { 'debit ok': (r) => r.status === 200 });
  }
}
