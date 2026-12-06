import type { Page } from '@playwright/test';

export const PUBLIC_PAGES = [
  '/',
  '/about',
  '/pricing',
  '/faq',
  '/contact',
  '/blogs',
  '/career-roadmap',
  '/career-roadmap/roadmaps',
  '/coding-challenges',
  '/interview-question',
  '/battles/demo',
];

// Reachable by URL but linked from no public page; checked for errors only.
export const UNLINKED_PAGES = ['/instant-battle', '/quiz'];

export const GATED_PAGES = [
  '/dashboard',
  '/admin',
  '/battle-zone',
  '/battle-zone/leaderboard',
  '/settings',
  '/profile',
  '/articles',
  '/resources',
  '/achievements',
  '/streak',
  '/create-battle',
  '/moderate',
];

export interface Problems {
  pageErrors: string[];
  consoleErrors: string[];
  failedRequests: string[];
}

export function watch(page: Page): Problems {
  const p: Problems = { pageErrors: [], consoleErrors: [], failedRequests: [] };
  page.on('pageerror', (e) => p.pageErrors.push(e.message.slice(0, 300)));
  page.on('console', (m) => {
    if (m.type() === 'error') p.consoleErrors.push(m.text().slice(0, 300));
  });
  page.on('requestfailed', (r) => {
    const why = r.failure()?.errorText ?? '';
    // A navigation or a superseded prefetch cancels in-flight requests.
    if (why.includes('ERR_ABORTED')) return;
    p.failedRequests.push(`${r.method()} ${r.url()} ${why}`);
  });
  page.on('response', (r) => {
    if (r.status() >= 400) {
      p.failedRequests.push(`${r.request().method()} ${r.url()} ${r.status()}`);
    }
  });
  return p;
}

export async function settle(page: Page) {
  await page
    .waitForLoadState('networkidle', { timeout: 15_000 })
    .catch(() => {});
}

export async function brokenImages(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.images)
      .filter((img) => img.complete && img.naturalWidth === 0 && img.src)
      .map((img) => img.currentSrc || img.src),
  );
}

export async function sameOriginLinks(page: Page): Promise<string[]> {
  const origin = new URL(page.url()).origin;
  const hrefs = await page.$$eval('a[href]', (as) =>
    as.map((a) => (a as HTMLAnchorElement).href),
  );
  return [
    ...new Set(
      hrefs.filter((h) => h.startsWith(origin)).map((h) => h.split('#')[0]),
    ),
  ];
}
