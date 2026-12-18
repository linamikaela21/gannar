import { expect, test } from '@playwright/test';
import { bet, newPlayer } from './player-helpers';

test('a rejected bet shows its reason and leaves the balance intact', async ({ page }) => {
  await newPlayer(page);

  await bet(page, '5000.00');

  await expect(page.getByRole('status')).toContainText('Apuesta rechazada');
  await expect(page.getByRole('status')).toContainText('No tenés saldo suficiente');
  // internal codes and amounts stay in the back office
  await expect(page.getByRole('status')).not.toContainText('INSUFFICIENT_FUNDS');
  await expect(page.getByTestId('balance-available')).toHaveText('USD 1000.00');
  await expect(page.getByTestId('activity-row').first()).toContainText('Rechazada');
});
