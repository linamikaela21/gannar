import { expect, test, type APIRequestContext } from '@playwright/test';

interface Rules {
  version: number;
  config: { limits: { maxStake: string } };
}

/** Bets `stake` on the first match for a fresh player, through the player BFF. */
async function placeBet(request: APIRequestContext, stake: string) {
  const created = await request.post('/api/player/players', {
    data: { displayName: 'E2E Reglas' },
  });
  const { id } = (await created.json()) as { id: string };
  const { matches } = (await (await request.get('/api/player/matches')).json()) as {
    matches: { eventId: string; isLive: boolean; markets: { market: string; odds: string }[] }[];
  };
  // The open pre-match market that kicks off last (the first rows may have finished already).
  const m = matches.filter((x) => x.markets.length > 0 && !x.isLive).at(-1);
  const k = m?.markets[0];
  if (!m || !k) throw new Error('no fixtures');
  const res = await request.post('/api/player/bets', {
    data: {
      playerId: id,
      stake,
      selections: [{ eventId: m.eventId, market: k.market, odds: k.odds, isLive: m.isLive }],
    },
  });
  return (await res.json()) as { status?: string; reasonCode?: string };
}

test('admin lowers a limit: new version in the history and the next bet respects it', async ({
  page,
}) => {
  await page.goto('/backoffice/rules');
  await page.getByRole('button', { name: 'ADMIN' }).click();
  await expect(page.getByRole('heading', { name: 'Reglas de riesgo' })).toBeVisible();

  // Other specs run in parallel against the same rules: keep the change small and restore it.
  const before = (await (await page.request.get('/api/admin/rules')).json()) as Rules;
  try {
    await expect(page.getByTestId('rules-version')).toHaveText(String(before.version));
    await page.getByLabel('Monto máximo').fill('150.00');
    await page.getByLabel('Motivo del cambio').fill('E2E: bajar monto máximo');
    await page.getByRole('button', { name: 'Publicar nueva versión' }).click();

    const next = String(before.version + 1);
    await expect(page.getByTestId('rules-version')).toHaveText(next);
    const entry = page.getByTestId('history-row').filter({ hasText: `v${next}` });
    await expect(entry).toContainText('E2E: bajar monto máximo');
    await expect(entry).toContainText('test-admin');
    await expect(entry).toContainText(`Monto máximo: ${before.config.limits.maxStake} → 150.00`);

    // The very next bet is evaluated with the new version.
    expect(await placeBet(page.request, '200.00')).toMatchObject({ reasonCode: 'STAKE_ABOVE_MAX' });
  } finally {
    const res = await page.request.post('/api/admin/rules', {
      data: { config: before.config, reason: 'E2E: restaurar' },
    });
    expect(res.ok()).toBe(true);
  }
});

test('an invalid value is refused with a message and publishes nothing', async ({ page }) => {
  await page.goto('/backoffice/rules');
  await page.getByRole('button', { name: 'ADMIN' }).click();
  await expect(page.getByTestId('rules-version')).toHaveText(/^\d+$/);
  const version = await page.getByTestId('rules-version').textContent();
  await page.getByLabel('Peso: frecuencia de apuestas').fill('90');
  await page.getByLabel('Motivo del cambio').fill('E2E: pesos inválidos');
  await page.getByRole('button', { name: 'Publicar nueva versión' }).click();
  await expect(page.getByTestId('rules-errors')).toHaveText('Los pesos deben sumar 100.');
  await expect(page.getByTestId('rules-version')).toHaveText(version ?? '');
});

test('OPERATOR sees the rules read only and cannot publish', async ({ page }) => {
  await page.goto('/backoffice/rules');
  await page.getByRole('button', { name: 'OPERATOR' }).click();
  await expect(page.getByTestId('rules-version')).toHaveText(/^\d+$/);
  await expect(page.getByLabel('Monto máximo')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Publicar nueva versión' })).toHaveCount(0);
  await expect(page.getByTestId('rules-readonly')).toContainText('Solo un ADMIN');
  // The history stays visible to the operator.
  await expect(page.getByTestId('history-row').first()).toBeVisible();

  const current = (await (await page.request.get('/api/admin/rules')).json()) as Rules;
  const res = await page.request.post('/api/admin/rules', {
    data: { config: current.config, reason: 'E2E: operator tries to publish' },
  });
  expect(res.status()).toBe(403);
});
