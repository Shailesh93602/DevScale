import { expect, test } from '@playwright/test';
import { GATED_PAGES, PUBLIC_PAGES, sameOriginLinks, settle } from './helpers';

// Width- and theme-independent checks; playwright.live.config.ts runs this file in one project.

test('every same-origin link on the public pages resolves', async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const links = new Set<string>();
  for (const path of PUBLIC_PAGES) {
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    await settle(page);
    for (const l of await sameOriginLinks(page)) links.add(l);
  }
  const broken: string[] = [];
  for (const url of links) {
    const r = await request.get(url, { maxRedirects: 5, timeout: 60_000 });
    if (r.status() >= 400) broken.push(`${url} → ${r.status()}`);
  }
  expect(broken, `${links.size} links checked`).toEqual([]);
});

for (const path of GATED_PAGES) {
  test(`gated page ${path} redirects to login`, async ({ page }) => {
    await page.goto(path);
    await expect(page).toHaveURL(
      new RegExp(`/auth/login\\?callbackUrl=${encodeURIComponent(path)}`),
    );
    await expect(page.locator('#login-email')).toBeVisible();
  });
}
