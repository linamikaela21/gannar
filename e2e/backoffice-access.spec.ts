import { expect, test, type Page } from '@playwright/test';

// Runs with AUTH_MODE=test: /auth/login shows a role picker instead of redirecting to Auth0.
async function loginAs(page: Page, role: 'OPERATOR' | 'ADMIN'): Promise<void> {
  await page.goto('/backoffice');
  await expect(page).toHaveURL(/\/auth\/login/);
  await page.getByRole('button', { name: role }).click();
  await expect(page).toHaveURL(/\/backoffice$/);
}

test('without a session the back office redirects to login', async ({ page, request }) => {
  await page.goto('/backoffice');
  await expect(page).toHaveURL(/\/auth\/login\?returnTo=%2Fbackoffice/);

  const api = await request.get('/api/admin/me');
  expect(api.status()).toBe(401);
});

test('OPERATOR enters the back office but not the admin area', async ({ page }) => {
  await loginAs(page, 'OPERATOR');
  await expect(page.getByRole('heading', { name: 'Back office' })).toBeVisible();
  await expect(page.getByTestId('backoffice-role')).toHaveText('OPERATOR');
  await expect(page.getByRole('link', { name: 'Administración' })).toHaveCount(0);

  await page.goto('/backoffice/admin');
  await expect(page.getByRole('heading', { name: 'Acceso denegado' })).toBeVisible();
  // A user without the role must still be able to leave the session.
  await expect(page.getByRole('link', { name: 'Cerrar sesión' })).toBeVisible();

  const me = await page.request.get('/api/admin/me');
  expect(me.status()).toBe(200);
  expect(await me.json()).toMatchObject({ roles: ['OPERATOR'] });
  const adminOnly = await page.request.get('/api/admin/me?require=ADMIN');
  expect(adminOnly.status()).toBe(403);
});

test('ADMIN reaches the admin area and can log out', async ({ page }) => {
  await loginAs(page, 'ADMIN');
  await expect(page.getByTestId('backoffice-role')).toHaveText('ADMIN');
  await page.getByRole('link', { name: 'Administración' }).click();
  await expect(page.getByRole('heading', { name: 'Administración' })).toBeVisible();
  // The admin area lists what only an ADMIN can do, not an empty page.
  await expect(page.getByRole('heading', { name: 'Niveles fijados a mano' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Editar reglas de riesgo' })).toBeVisible();

  const adminOnly = await page.request.get('/api/admin/me?require=ADMIN');
  expect(adminOnly.status()).toBe(200);

  await page.getByRole('link', { name: 'Cerrar sesión' }).click();
  await page.goto('/backoffice');
  await expect(page).toHaveURL(/\/auth\/login/);
});
