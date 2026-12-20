import { expect, test } from '@playwright/test';
import { bet, money, newPlayer } from './player-helpers';

// E2E runs a short schedule (playwright.config.ts): a match kicks off within ~40 s of being
// offered and is live for 10 s, so a whole match fits in one test.
test('when the match ends the bet is settled on its own and the balance updates', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await newPlayer(page);
  await bet(page, '10.00');
  await expect(page.getByTestId('balance-available')).toHaveText('USD 990.00');

  const row = page.getByTestId('activity-row').first();
  await expect(row).toContainText('En juego');
  // Nobody finishes the match: the clock does, for every player at once.
  await expect(row).toContainText(/Ganada|Perdida/, { timeout: 90_000 });
  const won = (await row.textContent())?.includes('Ganada') ?? false;
  const payout = money(await row.getByTestId('activity-payout').textContent());
  const expected = won ? 990 + payout : 990;
  await expect(page.getByTestId('balance-available')).toHaveText(`USD ${expected.toFixed(2)}`);
  await expect(
    page
      .getByTestId('match')
      .filter({ hasText: /Terminado · (Local|Empate|Visitante)/ })
      .first(),
  ).toBeVisible();
});
