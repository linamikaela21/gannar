import { expect, test, type Page } from '@playwright/test';
import { newPlayer, upcoming } from './player-helpers';
import { expectAccessible } from './a11y';

// Runs in the `mobile` project (playwright.config.ts): a phone viewport with touch.

/** No element pushes the page sideways. */
async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(innerWidth);
}

/** Picks the home win of the last upcoming match and bets `stake` from the coupon bar. */
async function betFromCouponBar(page: Page, stake: string): Promise<void> {
  await upcoming(page)
    .last()
    .getByRole('button', { name: /^Local/ })
    .click();
  const bar = page.getByTestId('coupon-bar');
  await expect(bar).toContainText('Cupón (1)');
  await bar.getByRole('button', { name: 'Ver cupón' }).click();
  await page.getByLabel('Monto').fill(stake);
  await page.getByRole('button', { name: 'Apostar' }).click();
}

test.describe('at 360 px', () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test('the player front fits the screen without sideways scroll', async ({ page }) => {
    await newPlayer(page);
    await expect(upcoming(page).first()).toBeVisible();
    await expect(page.getByTestId('activity-row')).toHaveCount(0);
    await expectNoHorizontalScroll(page);
  });

  test('the top bar fits: logo, player picker and new player button all on screen', async ({
    page,
  }) => {
    await newPlayer(page);
    const header = page.getByRole('banner');
    for (const control of [
      header.getByRole('img', { name: 'Gannar' }),
      header.getByLabel('Jugador'),
      header.getByRole('button', { name: 'Nuevo jugador' }),
    ]) {
      await expect(control).toBeInViewport({ ratio: 1 });
    }
    const box = await header.boundingBox();
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(360);
  });

  test('the activity fits the screen once there are bets', async ({ page }) => {
    await newPlayer(page);
    await betFromCouponBar(page, '10.00');
    await expect(page.getByTestId('activity-row').first()).toBeVisible();
    await expectNoHorizontalScroll(page);
  });
});

test('odds are touch-sized and the coupon bar stays on screen', async ({ page }) => {
  await newPlayer(page);
  const odd = upcoming(page)
    .first()
    .getByRole('button', { name: /^Local/ });
  const box = await odd.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);

  await page.mouse.wheel(0, 2000);
  await expect(page.getByTestId('coupon-bar')).toBeInViewport();
});

test('an accepted bet shows a toast on screen that goes away by itself', async ({ page }) => {
  await newPlayer(page);
  await betFromCouponBar(page, '10.00');

  const toast = page.getByRole('status').getByText('Apuesta aceptada');
  await expect(toast).toBeInViewport();
  await expect(toast).toBeHidden({ timeout: 8_000 });
});

test('a rejected bet stays on screen until it is closed', async ({ page }) => {
  await newPlayer(page);
  await betFromCouponBar(page, '5000.00');

  const toast = page.getByRole('status').getByText(/Apuesta rechazada/);
  await expect(toast).toBeInViewport();
  await page.waitForTimeout(5_000);
  await expect(toast).toBeVisible();
  await page.getByRole('button', { name: 'Cerrar aviso' }).click();
  await expect(toast).toBeHidden();
});

test('the player front has no accessibility violations (WCAG 2.1 AA)', async ({ page }) => {
  await newPlayer(page);
  await expect(upcoming(page).first()).toBeVisible();
  await betFromCouponBar(page, '10.00');
  await expect(page.getByTestId('activity-row').first()).toBeVisible();
  await expectAccessible(page);
});

test('the player front needs no login, the back office does', async ({ page }) => {
  // By design: demo players belong to this browser (signed cookie); no account needed.
  await newPlayer(page);
  await page.goto('/backoffice');
  await expect(page).toHaveURL(/\/auth\/login/);
});
