import { expect, type Page } from '@playwright/test';

/** Every spec starts with its own fresh demo player (1000.00), so runs never interfere. */
export async function newPlayer(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Nuevo jugador' }).click();
  await expect(page.getByTestId('balance-available')).toHaveText('USD 1000.00');
}

/** Picks the home win of the first match and places `stake`. */
export async function bet(page: Page, stake: string): Promise<void> {
  await page
    .getByTestId('match')
    .first()
    .getByRole('button', { name: /^Local/ })
    .click();
  await expect(page.getByTestId('coupon-selection')).toHaveCount(1);
  await page.getByLabel('Monto').fill(stake);
  await page.getByRole('button', { name: 'Apostar' }).click();
}

export const money = (text: string | null): number => Number((text ?? '').replace(/[^\d.]/g, ''));
