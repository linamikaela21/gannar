import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/** A fresh player through the player BFF; returns its id. */
async function newPlayer(request: APIRequestContext, name: string): Promise<string> {
  const created = await request.post('/api/player/players', { data: { displayName: name } });
  return ((await created.json()) as { id: string }).id;
}

/** Bets `stake` on the open pre-match market that kicks off last, through the player BFF. */
async function placeBet(request: APIRequestContext, playerId: string, stake: string) {
  const { matches } = (await (await request.get('/api/player/matches')).json()) as {
    matches: { eventId: string; isLive: boolean; markets: { market: string; odds: string }[] }[];
  };
  const m = matches.filter((x) => x.markets.length > 0 && !x.isLive).at(-1);
  const k = m?.markets[0];
  if (!m || !k) throw new Error('no fixtures');
  const res = await request.post('/api/player/bets', {
    data: {
      playerId,
      stake,
      selections: [{ eventId: m.eventId, market: k.market, odds: k.odds, isLive: m.isLive }],
    },
  });
  return (await res.json()) as { status?: string; reasonCode?: string };
}

async function loginAs(page: Page, role: 'OPERATOR' | 'ADMIN', path: string): Promise<void> {
  await page.goto(path);
  await page.getByRole('button', { name: role }).click();
}

test('ADMIN fixes a player level with a reason: audited, shown, and the next bet uses it', async ({
  page,
  request,
}) => {
  // Unique per run: the admin list keeps every manual level ever set, so a fixed name could match old rows.
  const name = `E2E Nivel ${String(Date.now())}`;
  const id = await newPlayer(request, name);
  await loginAs(page, 'ADMIN', `/backoffice/players/${id}`);
  await expect(page.getByRole('heading', { name })).toBeVisible();

  await page.getByLabel('Nivel fijo').selectOption('CRITICAL');
  await page.getByLabel('Motivo').fill('E2E: jugador en investigación');
  await page.getByRole('button', { name: 'Guardar nivel' }).click();

  await expect(page.getByTestId('player-level')).toHaveText('CRITICAL');
  await expect(page.getByTestId('player-level-source')).toHaveText('Fijado a mano');
  const row = page.getByTestId('level-change-row').first();
  await expect(row).toContainText('CRITICAL');
  await expect(row).toContainText('E2E: jugador en investigación');
  await expect(row).toContainText('test-admin');

  // CRITICAL caps the stake at 10 % (500.00 by default): 600.00 is refused, balance intact.
  expect(await placeBet(request, id, '600.00')).toMatchObject({
    status: 'REJECTED',
    reasonCode: 'STAKE_ABOVE_MAX',
  });

  // The admin area lists the player among the manual levels.
  await page.goto('/backoffice/admin');
  await expect(page.getByTestId('override-row').filter({ hasText: name })).toContainText(
    'CRITICAL',
  );

  // Back to automatic.
  await page.goto(`/backoffice/players/${id}`);
  await page.getByLabel('Nivel fijo').selectOption('');
  await page.getByLabel('Motivo').fill('E2E: investigación cerrada');
  await page.getByRole('button', { name: 'Guardar nivel' }).click();
  await expect(page.getByTestId('player-level-source')).toHaveText('Automático');
});

test('OPERATOR sees the player level but cannot change it', async ({ page, request }) => {
  const id = await newPlayer(request, 'E2E Nivel Operador');
  await loginAs(page, 'OPERATOR', `/backoffice/players/${id}`);
  await expect(page.getByRole('heading', { name: 'E2E Nivel Operador' })).toBeVisible();
  await expect(page.getByTestId('player-level-source')).toHaveText('Automático');
  await expect(page.getByRole('button', { name: 'Guardar nivel' })).toHaveCount(0);

  const res = await page.request.post(`/api/admin/players/${id}/level`, {
    data: { level: 'LOW', reason: 'E2E: operator tries' },
  });
  expect(res.status()).toBe(403);
});
