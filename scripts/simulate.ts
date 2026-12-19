// Activity simulator against the HTTP API, as a real provider would call it:
//   PROVIDER_API_KEY=gk_... npm run simulate -- --profile burst --players 3 --ticks 5 --settle
// Players are created through the demo player API; bets go through /api/provider/reserve →
// debit → settle with the API key. Load testing is k6's job (load/), not this script's.
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import {
  betResult,
  computePayout,
  formatMoney,
  generateMatches,
  isSimProfile,
  parseMoney,
  parseOdds,
  planBets,
  SIM_PROFILES,
  type SimProfile,
} from '@gannar/core';

const { values } = parseArgs({
  options: {
    profile: { type: 'string', default: 'casual' },
    players: { type: 'string', default: '1' },
    ticks: { type: 'string', default: '3' },
    settle: { type: 'boolean', default: false },
    url: { type: 'string', default: process.env.SIM_BASE_URL ?? 'http://localhost:3000' },
  },
});

const profile = values.profile;
const players = Number(values.players);
const ticks = Number(values.ticks);
const apiKey = process.env.PROVIDER_API_KEY;
if (!isSimProfile(profile)) {
  throw new Error(`--profile must be one of: ${SIM_PROFILES.join(', ')}`);
}
if (!Number.isInteger(players) || players < 1 || !Number.isInteger(ticks) || ticks < 1) {
  throw new Error('--players and --ticks must be positive integers');
}
const simProfile: SimProfile = profile;
if (!apiKey) throw new Error('PROVIDER_API_KEY is required (see npm run provider:key)');

async function post(path: string, body: unknown, auth = true): Promise<Record<string, unknown>> {
  const res = await fetch(new URL(path, values.url), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(auth && apiKey ? { 'x-api-key': apiKey } : {}),
    },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status >= 500 || res.status === 401) {
    throw new Error(`${path}: HTTP ${String(res.status)} ${JSON.stringify(json)}`);
  }
  return json;
}

const totals = { placed: 0, accepted: 0, rejected: 0, settled: 0 };
const reasons: Record<string, number> = {};

async function simulatePlayer(n: number): Promise<void> {
  // With the provider key, player creation is not rate limited per IP.
  const created = await post('/api/player/players', { displayName: `CLI ${profile} ${String(n)}` });
  const playerId = String(created.id);
  for (let t = 0; t < ticks; t++) {
    const seed = Math.floor(Math.random() * 1e9) + 1;
    for (const bet of planBets(simProfile, generateMatches(seed), seed)) {
      const reserveId = `sim-${randomUUID()}`;
      const potentialPayout = computePayout(
        parseMoney(bet.stake),
        bet.selections.map((s) => parseOdds(s.odds)),
      );
      const reserved = await post('/api/provider/reserve', {
        reserveId,
        playerId,
        currency: 'USD',
        stake: bet.stake,
        potentialPayout: formatMoney(potentialPayout),
        selections: bet.selections,
      });
      totals.placed++;
      if (reserved.status !== 'ACCEPTED') {
        totals.rejected++;
        const code = typeof reserved.reasonCode === 'string' ? reserved.reasonCode : 'OTHER';
        reasons[code] = (reasons[code] ?? 0) + 1;
        continue;
      }
      totals.accepted++;
      await post('/api/provider/debit', { reserveId, playerId, amount: bet.stake });
      if (values.settle) {
        const result = betResult(bet.selections);
        await post('/api/provider/settle', {
          reserveId,
          playerId,
          result,
          ...(result === 'WON' ? { payout: formatMoney(potentialPayout) } : {}),
        });
        totals.settled++;
      }
    }
  }
}

const started = Date.now();
await Promise.all(Array.from({ length: players }, (_, i) => simulatePlayer(i + 1)));
console.log(
  JSON.stringify(
    { profile, players, ticks, ...totals, reasons, ms: Date.now() - started },
    null,
    2,
  ),
);
