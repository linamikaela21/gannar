import { expect, test } from '@playwright/test';

test('home page renders the GANNAR brand', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle(/GANNAR/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

test('health endpoint answers', async ({ request }) => {
  const res = await request.get('/api/health');
  expect(res.ok()).toBe(true);
  expect(await res.json()).toMatchObject({ status: 'ok' });
});
