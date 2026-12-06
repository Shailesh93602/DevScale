import { expect, test } from '@playwright/test';
import { settle, signedInPage, type UserKey } from './helpers';

// Every signed-in page loads for its role with no uncaught error, console error or failed request.
const STUDENT_PAGES = [
  '/dashboard',
  '/career-roadmap',
  '/career-roadmap/roadmaps',
  '/coding-challenges',
  '/battle-zone',
  '/battle-zone/battles',
  '/battle-zone/my-battles',
  '/battle-zone/leaderboard',
  '/battle-zone/statistics',
  '/battle-zone/create',
  '/instant-battle',
  '/profile',
  '/profile/edit',
  '/settings',
  '/articles',
  '/resources',
  '/achievements',
  '/streak',
  '/interview-question',
  '/blogs',
  '/pricing',
  '/placement-preparation',
  '/tech-interests-assessment',
  '/details',
  '/doubts',
  '/battle-zone/community',
  '/events',
];
const ADMIN_PAGES = ['/admin', '/moderate'];

const cases: [UserKey, string][] = [
  ...STUDENT_PAGES.map((p) => ['student', p] as [UserKey, string]),
  ...ADMIN_PAGES.map((p) => ['admin', p] as [UserKey, string]),
];

for (const [who, path] of cases) {
  test(`${who} ${path} loads cleanly`, async ({ browser }) => {
    const { page, problems } = await signedInPage(browser, who);
    const res = await page.goto(path, { waitUntil: 'domcontentloaded' });
    expect(res?.status()).toBeLessThan(400);
    await settle(page);
    await page.waitForTimeout(1000);
    expect(new URL(page.url()).pathname, 'not bounced to login').not.toMatch(
      /^\/auth/,
    );
    // /battle-zone and /instant-battle open with an h2 (no h1): see docs/QA_TEST_PLAN.md.
    await expect(page.locator('h1, h2').first()).toBeVisible();
    expect(problems.pageErrors, 'uncaught errors').toEqual([]);
    expect(problems.consoleErrors, 'console errors').toEqual([]);
    expect(problems.failedResponses, 'failed requests').toEqual([]);
    await page.context().close();
  });
}
