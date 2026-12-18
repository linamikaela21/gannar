import { expect, test } from '@playwright/test';
import { bet, money, newPlayer } from './player-helpers';

test('finishing the match settles the bet and updates the balance', async ({ page }) => {
  await newPlayer(page);
  await bet(page, '10.00');
  await expect(page.getByTestId('balance-available')).toHaveText('USD 990.00');

  const row = page.getByTestId('activity-row').first();
  await row.getByRole('button', { name: 'Finalizar partido' }).click();

  await expect(row).toContainText(/Ganada|Perdida/);
  await expect(row.getByRole('button', { name: 'Finalizar partido' })).toHaveCount(0);
  const won = (await row.textContent())?.includes('Ganada') ?? false;
  const payout = money(await row.getByTestId('activity-payout').textContent());
  const expected = won ? 990 + payout : 990;
  expect(won ? payout : 0).toBeGreaterThanOrEqual(0);
  await expect(page.getByTestId('balance-available')).toHaveText(`USD ${expected.toFixed(2)}`);
});
