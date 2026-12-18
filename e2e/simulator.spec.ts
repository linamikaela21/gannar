import { expect, test } from '@playwright/test';

const count = async (text: Promise<string | null>) => Number(await text);

test('operator runs a scenario and its activity is visible in the back office', async ({
  page,
}) => {
  await page.goto('/backoffice/simulator');
  await page.getByRole('button', { name: 'OPERATOR' }).click();
  await expect(page.getByRole('heading', { name: 'Simulador de actividad' })).toBeVisible();

  await page.getByLabel('Perfil').selectOption('burst');
  await page.getByLabel('Ticks').fill('2');
  await page.getByLabel('Liquidar apuestas abiertas al terminar').check();
  await page.getByRole('button', { name: 'Correr escenario' }).click();

  await expect(page.getByTestId('sim-status')).toHaveText('Terminado', { timeout: 30_000 });
  const placed = await count(page.getByTestId('sim-placed').textContent());
  const accepted = await count(page.getByTestId('sim-accepted').textContent());
  const rejected = await count(page.getByTestId('sim-rejected').textContent());
  expect(placed).toBeGreaterThanOrEqual(20);
  expect(accepted + rejected).toBe(placed);
  await expect(page.getByTestId('sim-settled')).toHaveText(String(accepted));

  // The simulated player and its decisions show up in the back office.
  await page.getByRole('link', { name: 'Ver jugador' }).click();
  await expect(page.getByRole('heading', { name: 'Simulador · burst' })).toBeVisible();
  await expect(page.getByTestId('decision-row').first()).toBeVisible();
});

test('the simulator step API requires a back office session', async ({ request }) => {
  const res = await request.post('/api/admin/simulator/step', {
    data: { profile: 'casual', seed: 1 },
  });
  expect(res.status()).toBe(401);
});
