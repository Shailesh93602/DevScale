import { expect, test } from '@playwright/test';
import {
  PUBLIC_PAGES,
  UNLINKED_PAGES,
  brokenImages,
  settle,
  watch,
} from './helpers';

// What an anonymous visitor to the deployed site sees. Read-only: never signs
// in, submits a form or writes. See docs/QA_TEST_PLAN.md for the matrix.

for (const path of PUBLIC_PAGES) {
  test(`public page ${path} renders cleanly`, async ({ page }, info) => {
    const problems = watch(page);
    const res = await page.goto(path, { waitUntil: 'domcontentloaded' });
    expect(res?.status(), `${path} status`).toBe(200);
    await settle(page);

    const main = page.locator('main').first();
    await expect(main).toBeVisible();
    const text = (await main.innerText()).replace(/\s+/g, ' ').trim();
    expect(text.length, `${path} has real content in <main>`).toBeGreaterThan(
      80,
    );
    await expect(page.locator('h1').first()).toBeVisible();

    const broken = await brokenImages(page);
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );

    expect(problems.pageErrors, `uncaught errors on ${path}`).toEqual([]);
    expect(problems.consoleErrors, `console errors on ${path}`).toEqual([]);
    expect(problems.failedRequests, `failed requests on ${path}`).toEqual([]);
    expect(broken, `broken images on ${path}`).toEqual([]);
    expect(
      overflow,
      `${path} scrolls sideways on ${info.project.name}`,
    ).toBeLessThanOrEqual(2);
  });
}

for (const path of UNLINKED_PAGES) {
  test(`unlinked page ${path} loads without errors`, async ({ page }) => {
    const problems = watch(page);
    const res = await page.goto(path, { waitUntil: 'domcontentloaded' });
    expect(res?.status()).toBe(200);
    await settle(page);
    expect(problems.pageErrors).toEqual([]);
    expect(problems.consoleErrors).toEqual([]);
    expect(problems.failedRequests).toEqual([]);
  });
}

test('a roadmap detail page renders', async ({ page }) => {
  const problems = watch(page);
  await page.goto('/career-roadmap/roadmaps', {
    waitUntil: 'domcontentloaded',
  });
  await settle(page);
  await page
    .getByRole('button', { name: /view roadmap/i })
    .first()
    .click();
  await page.waitForURL(/\/career-roadmap\/(?!roadmaps)[^/?]+$/);
  await settle(page);
  await expect(page.locator('h1').first()).toBeVisible();
  expect(problems.pageErrors).toEqual([]);
  expect(problems.consoleErrors).toEqual([]);
  expect(problems.failedRequests).toEqual([]);
});

test('auth pages render their forms', async ({ page }) => {
  const problems = watch(page);
  await page.goto('/auth/login');
  await expect(page.locator('#login-email')).toBeVisible();
  await expect(page.locator('#login-password')).toBeVisible();
  await expect(page.locator('button[type="submit"]').first()).toBeVisible();

  await page.goto('/auth/register');
  await expect(
    page.getByRole('textbox', { name: /email/i }).first(),
  ).toBeVisible();
  await expect(page.locator('input[type="password"]').first()).toBeVisible();

  await page.goto('/auth/forgot-password');
  await expect(page.getByRole('textbox', { name: /email/i })).toBeVisible();

  // Without a recovery link the page must explain itself, not show a dead form.
  await page.goto('/auth/reset-password');
  await settle(page);
  await expect(page.locator('main').first()).toContainText(
    /link|expired|request|reset/i,
  );

  expect(problems.pageErrors).toEqual([]);
  expect(problems.consoleErrors).toEqual([]);
});

test('an unknown URL shows the not-found page, not a crash', async ({
  page,
}) => {
  const res = await page.goto('/this-page-does-not-exist');
  expect(res?.status()).toBe(404);
  await expect(page.locator('body')).toContainText(/not found|404/i);
});
