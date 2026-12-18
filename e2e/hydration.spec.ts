import { expect, test } from '@playwright/test';

/**
 * Browser extensions (e.g. ColorZilla adds `cz-shortcut-listen`, Grammarly adds `data-gr-*`)
 * write attributes on <body> before React hydrates. That must not break hydration, while
 * real mismatches inside the app must still be reported (the flag only covers <body> itself).
 */
test('an attribute injected on <body> by an extension does not cause a hydration error', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.addInitScript(() => {
    new MutationObserver((_, observer) => {
      // document.body is typed as always present, but it is null while the HTML is parsed.
      const body = document.querySelector('body');
      if (body) {
        body.setAttribute('cz-shortcut-listen', 'true');
        observer.disconnect();
      }
    }).observe(document, { childList: true, subtree: true });
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.waitForTimeout(500);
  expect(errors.filter((e) => /hydrat/i.test(e))).toEqual([]);
});
