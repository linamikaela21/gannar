import { expect, test } from '@playwright/test';

test('robots.txt keeps crawlers out of the back office and points to the sitemap', async ({
  request,
}) => {
  const res = await request.get('/robots.txt');
  expect(res.ok()).toBe(true);
  const body = await res.text();
  expect(body).toContain('Allow: /');
  expect(body).toContain('Disallow: /backoffice');
  expect(body).toContain('Disallow: /api/');
  expect(body).toMatch(/Sitemap: https?:\/\/.+\/sitemap\.xml/);
});

test('sitemap.xml lists the home page', async ({ request }) => {
  const res = await request.get('/sitemap.xml');
  expect(res.ok()).toBe(true);
  expect(await res.text()).toMatch(/<loc>https?:\/\/[^<]+\/<\/loc>/);
});

test('the home page has description, canonical, social preview and icons', async ({ page }) => {
  await page.goto('/');
  const head = page.locator('head');
  await expect(head.locator('meta[name="description"]')).toHaveAttribute('content', /apuestas/i);
  await expect(head.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    /^https?:\/\/[^/]+\/?$/,
  );
  await expect(head.locator('meta[property="og:title"]')).toHaveAttribute('content', /GANNAR/);
  await expect(head.locator('meta[property="og:image"]')).toHaveAttribute('content', /\S+/);
  await expect(head.locator('meta[name="twitter:card"]')).toHaveAttribute(
    'content',
    'summary_large_image',
  );
  await expect(head.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#0f1328');
  await expect(head.locator('link[rel="icon"]').first()).toHaveAttribute('href', /icon/);
  await expect(head.locator('meta[name="robots"]')).toHaveCount(0);
});

test('the social preview image and the icon are served', async ({ request }) => {
  const og = await request.get('/opengraph-image');
  expect(og.ok()).toBe(true);
  expect(og.headers()['content-type']).toContain('image/png');
  expect((await request.get('/icon.svg')).ok()).toBe(true);
});

test('the login and the back office ask not to be indexed', async ({ page }) => {
  await page.goto('/backoffice');
  await expect(page).toHaveURL(/\/auth\/login/);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);

  await page.getByRole('button', { name: 'OPERATOR' }).click();
  await expect(page.getByRole('heading', { name: 'Back office' })).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
});
