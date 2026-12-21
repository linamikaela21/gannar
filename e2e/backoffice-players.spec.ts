import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/** Fresh player with one accepted and one rejected bet, created through the player BFF. */
async function playerWithActivity(request: APIRequestContext): Promise<string> {
  const created = await request.post('/api/player/players', {
    data: { displayName: 'E2E Riesgo' },
  });
  const { id } = (await created.json()) as { id: string };
  const matches = (await (await request.get('/api/player/matches')).json()) as {
    matches: { eventId: string; isLive: boolean; markets: { market: string; odds: string }[] }[];
  };
  // The open match that kicks off last (short E2E schedule: earlier ones may close meanwhile).
  const m = matches.matches.filter((x) => x.markets.length > 0 && !x.isLive).at(-1);
  const k = m?.markets[0];
  if (!m || !k) throw new Error('no fixtures');
  const selections = [{ eventId: m.eventId, market: k.market, odds: k.odds, isLive: m.isLive }];
  for (const stake of ['10.00', '5000.00']) {
    const res = await request.post('/api/player/bets', {
      data: { playerId: id, stake, selections },
    });
    expect(res.ok()).toBe(true);
  }
  return id;
}

async function loginAsOperator(page: Page): Promise<void> {
  await page.goto('/backoffice');
  await page.getByRole('button', { name: 'OPERATOR' }).click();
  await expect(page.getByRole('heading', { name: 'Back office' })).toBeVisible();
}

test('operator sees players with level, signals, analysed requests and decision explanations', async ({
  page,
  request,
}) => {
  const playerId = await playerWithActivity(request);
  await loginAsOperator(page);

  // Metrics and the newest player (first row) with its counters.
  await expect(page.getByTestId('metric-decisions')).toBeVisible();
  // Rejection reasons are shown in plain Spanish, never as internal codes.
  await expect(page.getByText(/Motivos de rechazo:.*Saldo insuficiente/)).toBeVisible();
  await expect(page.locator('main')).not.toContainText('INSUFFICIENT_FUNDS');
  const row = page.getByTestId('player-row').filter({ hasText: playerId });
  await expect(row).toContainText('2'); // requests analysed
  await expect(row.getByTestId('player-level')).toHaveText(/LOW|MEDIUM|HIGH|CRITICAL/);

  // Player detail: signals and its decisions.
  await row.getByRole('link', { name: 'E2E Riesgo' }).click();
  await expect(page.getByRole('heading', { name: 'E2E Riesgo' })).toBeVisible();
  await expect(page.getByText('Exposición del jugador')).toBeVisible();
  await expect(page.getByText('Frecuencia de apuestas')).toBeVisible();
  const rejected = page.getByTestId('decision-row').filter({ hasText: 'Saldo insuficiente' });
  await expect(rejected).toHaveCount(1);

  // Decision explanation: reason, limits checked and the config version in force.
  await rejected.getByRole('link', { name: /Ver/ }).click();
  await expect(page.getByRole('heading', { name: /Decisión/ })).toBeVisible();
  await expect(page.getByTestId('decision-outcome')).toHaveText('REJECTED');
  await expect(page.getByTestId('decision-reason')).toHaveText('Saldo insuficiente');
  await expect(page.getByText(/Versión de reglas/)).toBeVisible();
  await expect(page.getByText('Señales')).toBeVisible();
  await expect(page.getByTestId('decision-player-level')).toHaveText(/LOW|MEDIUM|HIGH|CRITICAL/);

  // Exposure and timings read as tables, not raw JSON.
  await expect(page.getByTestId('exposure-row').first()).toBeVisible();
  await expect(
    page.getByTestId('timing-row').filter({ hasText: 'Espera del lock del jugador' }),
  ).toBeVisible();
  await expect(page.getByTestId('timing-total')).toContainText('ms');
  await expect(page.locator('main')).not.toContainText('timingsMs');
});

test('the players table refreshes by polling without reloading the page', async ({
  page,
  request,
}) => {
  await loginAsOperator(page);
  const playerId = await playerWithActivity(request);
  // No reload: the new player appears on the next poll (every 2.5 s).
  await expect(page.getByTestId('player-row').filter({ hasText: playerId })).toBeVisible({
    timeout: 6000,
  });
});

test('the logo takes the operator to the home page', async ({ page }) => {
  await loginAsOperator(page);
  await page.getByRole('link', { name: 'Gannar' }).click();
  // The player front then remembers its player in `?player=`.
  await expect(page).toHaveURL(/\/(\?player=[\w-]+)?$/);
  await expect(page.getByRole('link', { name: 'Gannar' })).toHaveAttribute('href', '/');
});
