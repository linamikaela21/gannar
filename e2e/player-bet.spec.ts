import { expect, test } from '@playwright/test';
import { bet, newPlayer, upcoming } from './player-helpers';

test('player sees scheduled matches with odds, places an accepted bet and gets debited', async ({
  page,
}) => {
  await newPlayer(page);
  await expect(upcoming(page).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Finalizar partido' })).toHaveCount(0);

  await bet(page, '10.00');

  await expect(page.getByRole('status')).toContainText('Apuesta aceptada');
  await expect(page.getByTestId('balance-available')).toHaveText('USD 990.00');
  const row = page.getByTestId('activity-row').first();
  await expect(row).toContainText('En juego');
  await expect(row).toContainText('Se liquida al terminar el partido');
  await expect(row).toContainText('10.00');
  // the bet selections leave the coupon once accepted
  await expect(page.getByTestId('coupon-selection')).toHaveCount(0);
});

test('picks made while a bet is in flight stay in the coupon', async ({ page }) => {
  await newPlayer(page);
  // Hold the bet request so the next pick really happens while it is in flight.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/player/bets', async (route) => {
    if (route.request().method() === 'POST') await held;
    await route.continue();
  });
  await bet(page, '10.00');
  await upcoming(page)
    .nth(-2)
    .getByRole('button', { name: /^Empate/ })
    .click();
  release();

  await expect(page.getByRole('status')).toContainText('Apuesta aceptada');
  await expect(page.getByTestId('coupon-selection')).toHaveCount(1);
});

test('reloading the page keeps the selected player and its balance', async ({ page, request }) => {
  await newPlayer(page);
  await bet(page, '10.00');
  await expect(page.getByTestId('balance-available')).toHaveText('USD 990.00');
  const selected = await page.getByLabel('Jugador').inputValue();

  // Someone else creates a newer player (e.g. the simulator): it must not take over on reload.
  await request.post('/api/player/players', { data: { displayName: 'Otro jugador' } });
  await page.reload();

  await expect(page.getByLabel('Jugador')).toHaveValue(selected);
  await expect(page.getByTestId('balance-available')).toHaveText('USD 990.00');
});
