import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { expectAccessible } from './a11y';

// Runs in the `mobile` project (playwright.config.ts), narrowed to a 360 px phone.
test.use({ viewport: { width: 360, height: 740 } });

/** A fresh player with one accepted and one rejected bet, so every table has rows. */
async function playerWithActivity(request: APIRequestContext): Promise<string> {
  const created = await request.post('/api/player/players', {
    data: { displayName: 'E2E Mobile' },
  });
  const { id } = (await created.json()) as { id: string };
  const { matches } = (await (await request.get('/api/player/matches')).json()) as {
    matches: { eventId: string; isLive: boolean; markets: { market: string; odds: string }[] }[];
  };
  const m = matches.filter((x) => x.markets.length > 0 && !x.isLive).at(-1);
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

async function loginAsAdmin(page: Page): Promise<void> {
  await page.goto('/backoffice');
  await page.getByRole('button', { name: 'ADMIN' }).click();
  await expect(page.getByRole('heading', { name: 'Back office' })).toBeVisible();
}

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(innerWidth);
}

test('the menu folds on a phone and navigates', async ({ page }) => {
  await loginAsAdmin(page);
  const nav = page.getByRole('navigation');
  await expect(nav.getByRole('link', { name: 'Reglas' })).toBeHidden();
  await expectNoHorizontalScroll(page);

  await nav.getByRole('button', { name: 'Menú' }).click();
  await expect(nav.getByRole('link', { name: 'Cerrar sesión' })).toBeInViewport();
  await expect(nav.getByTestId('backoffice-role')).toHaveText('ADMIN');
  await nav.getByRole('link', { name: 'Reglas' }).click();
  await expect(page).toHaveURL(/\/backoffice\/rules$/);
});

test('every back office screen fits 360 px and passes axe', async ({ page, request }) => {
  const playerId = await playerWithActivity(request);
  await loginAsAdmin(page);

  // Home: metrics, players and decisions.
  await expect(page.getByTestId('player-row').first()).toBeVisible();
  await expect(page.getByTestId('decision-row').first()).toBeVisible();
  await expectNoHorizontalScroll(page);
  await expectAccessible(page);

  // Player detail, then the explanation of one of its decisions.
  await page.goto(`/backoffice/players/${encodeURIComponent(playerId)}`);
  await expect(page.getByTestId('decision-row').first()).toBeVisible();
  await expectNoHorizontalScroll(page);
  await expectAccessible(page);

  await page.getByRole('link', { name: 'Ver explicación' }).first().click();
  await expect(page.getByRole('heading', { name: /^Decisión #/ })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await expectAccessible(page);

  // Rules: the form fits and the publish button is reachable.
  await page.goto('/backoffice/rules');
  await expect(page.getByTestId('history-row').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Publicar nueva versión' })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await expectAccessible(page);

  await page.goto('/backoffice/simulator');
  await expect(page.getByRole('button', { name: 'Correr escenario' })).toBeEnabled();
  await expectNoHorizontalScroll(page);
  await expectAccessible(page);

  await page.goto('/backoffice/admin');
  await expect(page.getByRole('heading', { name: 'Administración' })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await expectAccessible(page);
});
