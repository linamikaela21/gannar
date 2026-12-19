// Shared helpers for the k6 scenarios (k6 runtime, not Node).
import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

// 429 PLAYER_BUSY is deliberate backpressure (the provider retries), not a failure.
http.setResponseCallback(http.expectedStatuses(200, 201, 202, 429));
export const playerBusy = new Counter('player_busy_429');

export const BASE_URL = __ENV.BASE_URL || 'http://localhost:8080';
export const HEADERS = {
  'content-type': 'application/json',
  'x-api-key': __ENV.PROVIDER_API_KEY || 'load-test-key',
};

// The provider key lifts the per-IP limit on demo player creation.
export function createPlayers(n) {
  const ids = [];
  for (let i = 0; i < n; i++) {
    const r = http.post(
      `${BASE_URL}/api/player/players`,
      JSON.stringify({ displayName: `k6 ${i}` }),
      {
        headers: HEADERS,
      },
    );
    if (r.status === 200 || r.status === 201) ids.push(r.json('id'));
  }
  if (ids.length < n) throw new Error(`created ${ids.length}/${n} players`);
  return ids;
}

export function provider(op, body) {
  const res = http.post(`${BASE_URL}/api/provider/${op}`, JSON.stringify(body), {
    headers: HEADERS,
    tags: { op },
  });
  if (res.status === 429) playerBusy.add(1);
  return res;
}

export function reserveBody(reserveId, playerId, stake, odds, eventId, isLive = false) {
  // Payout from the rounded odds the provider sends, exactly as the service validates it.
  const o = Math.round(odds * 100) / 100;
  const st = Math.round(stake * 100) / 100;
  return {
    reserveId,
    playerId,
    currency: 'USD',
    stake: st.toFixed(2),
    potentialPayout: (st * o).toFixed(2),
    selections: [{ eventId, market: 'Ganador del partido', odds: o.toFixed(2), isLive }],
  };
}

export const uid = (prefix) => `${prefix}-${__VU}-${__ITER}-${Date.now()}`;

export function decided(res) {
  return check(res, {
    'reserve decided (200) or busy (429)': (r) => r.status === 200 || r.status === 429,
    'never a 5xx': (r) => r.status < 500,
  });
}
