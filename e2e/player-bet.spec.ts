import { expect, test } from '@playwright/test';
import { bet, newPlayer } from './player-helpers';

test('player sees matches with odds, places an accepted bet and gets debited', async ({ page }) => {
  await newPlayer(page);
  await expect(page.getByTestId('match')).toHaveCount(6);

  await bet(page, '10.00');

  await expect(page.getByRole('status')).toContainText('Apuesta aceptada');
  await expect(page.getByTestId('balance-available')).toHaveText('USD 990.00');
  const row = page.getByTestId('activity-row').first();
  await expect(row).toContainText('Debitada');
  await expect(row).toContainText('10.00');
  // the bet selections leave the coupon once accepted
  await expect(page.getByTestId('coupon-selection')).toHaveCount(0);
});

test('picks made while a bet is in flight stay in the coupon', async ({ page }) => {
  await newPlayer(page);
  await bet(page, '10.00');
  // Picked right after "Apostar", before the response arrives.
  await page
    .getByTestId('match')
    .nth(1)
    .getByRole('button', { name: /^Empate/ })
    .click();

  await expect(page.getByRole('status')).toContainText('Apuesta aceptada');
  await expect(page.getByTestId('coupon-selection')).toHaveCount(1);
});
