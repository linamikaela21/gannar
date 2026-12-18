import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPlayer, getBalance } from '@gannar/db';
import { createTestDb, type TestDb } from '@gannar/db/testing';
import { handleProvider, type ProviderDeps, type ProviderOperation } from './provider-handler';

const KEY = 'test-provider-key-123';
let db: TestDb;
let deps: ProviderDeps;
const deferred: (() => Promise<unknown>)[] = [];
const logs: Record<string, unknown>[] = [];

beforeAll(async () => {
  db = await createTestDb(20);
  await createPlayer(db.pool, { id: 'P-1', currency: 'USD', initialBalance: 10_000n });
  deps = {
    pool: db.pool,
    apiKeySha256: createHash('sha256').update(KEY).digest('hex'),
    defer: (task) => deferred.push(task),
    log: (e) => logs.push(e),
  };
});
afterAll(async () => {
  await db.close();
});

function call(op: ProviderOperation, body: unknown, key: string | null = KEY): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (key !== null) headers['x-api-key'] = key;
  return handleProvider(
    op,
    new Request(`http://test/api/provider/${op}`, {
      method: 'POST',
      headers,
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    deps,
  );
}

async function runDeferred(): Promise<void> {
  while (deferred.length) await deferred.shift()?.();
}

const reserveBody = (reserveId: string, stake = '20.00') => ({
  reserveId,
  playerId: 'P-1',
  currency: 'USD',
  stake,
  potentialPayout: (Number(stake) * 2.5).toFixed(2),
  selections: [{ eventId: 'E-1', market: 'Ganador del partido', odds: '2.50', isLive: false }],
});

describe('provider API authentication', () => {
  it.each([
    ['missing', null],
    ['wrong', 'nope'],
  ])('rejects a %s API key with 401 and moves no money', async (_label, key) => {
    const res = await call('reserve', reserveBody('R-auth'), key);
    expect(res.status).toBe(401);
    expect(await getBalance(db.pool, 'P-1')).toEqual({ available: 10_000n, reserved: 0n });
  });

  it('accepts the key as a Bearer token too', async () => {
    const res = await handleProvider(
      'reserve',
      new Request('http://test/api/provider/reserve', {
        method: 'POST',
        headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify(reserveBody('R-bearer')),
      }),
      deps,
    );
    expect(res.status).toBe(200);
  });

  it('fails closed when no key is configured', async () => {
    const res = await handleProvider(
      'reserve',
      new Request('http://test/api/provider/reserve', {
        method: 'POST',
        headers: { 'x-api-key': KEY },
        body: JSON.stringify(reserveBody('R-noconf')),
      }),
      { ...deps, apiKeySha256: undefined },
    );
    expect(res.status).toBe(401);
  });
});

describe('provider API operations', () => {
  it('answers 400 to malformed JSON', async () => {
    const res = await call('reserve', '{not json');
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'INVALID_JSON' });
  });

  it('runs the full flow reserve -> debit -> settle and pays after the response', async () => {
    const r = await call('reserve', reserveBody('R-flow'));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ reserveId: 'R-flow', status: 'ACCEPTED' });
    expect(r.headers.get('x-request-id')).toBeTruthy();
    expect(r.headers.get('server-timing')).toMatch(/^total;dur=\d/);

    const d = await call('debit', { reserveId: 'R-flow', playerId: 'P-1', amount: '20.00' });
    expect(d.status).toBe(200);

    const s = await call('settle', {
      reserveId: 'R-flow',
      playerId: 'P-1',
      result: 'WON',
      payout: '50.00',
    });
    expect(s.status).toBe(202);
    await runDeferred(); // what next/server `after` does once the response is sent
    // 100.00 - 20.00 (R-bearer, still reserved) - 20.00 (R-flow, debited) + 50.00 payout
    expect(await getBalance(db.pool, 'P-1')).toEqual({ available: 11_000n, reserved: 2_000n });
  });

  it('marks replays of a retried request', async () => {
    const first = await call('reserve', reserveBody('R-replay'));
    const again = await call('reserve', reserveBody('R-replay'));
    expect(first.headers.get('idempotent-replayed')).toBe('false');
    expect(again.headers.get('idempotent-replayed')).toBe('true');
    expect(await again.json()).toEqual(await first.json());
  });

  it('logs enough to explain a rejection and where the time went', async () => {
    logs.length = 0;
    await call('reserve', reserveBody('R-big', '9000.00'));
    expect(logs).toContainEqual(
      expect.objectContaining({
        op: 'reserve',
        reserveId: 'R-big',
        playerId: 'P-1',
        httpStatus: 200,
        outcome: 'REJECTED',
        reasonCode: 'INSUFFICIENT_FUNDS',
      }),
    );
    const entry = logs.find((l) => l.reserveId === 'R-big');
    expect(typeof entry?.latencyMs).toBe('number');
    expect(typeof entry?.decisionId).toBe('number');
  });
});
