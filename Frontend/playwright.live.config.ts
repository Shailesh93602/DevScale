import fs from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

// Anonymous, read-only smoke test of a deployed site; starts no server.
// BASE_URL=https://eduscale.vercel.app npx playwright test -c playwright.live.config.ts
const BASE_URL = process.env.BASE_URL;
if (!BASE_URL)
  throw new Error('BASE_URL is required, e.g. https://eduscale.vercel.app');

const chromium = process.env.CHROMIUM_PATH;
const launchOptions =
  chromium && fs.existsSync(chromium) ? { executablePath: chromium } : {};

const desktop = {
  ...devices['Desktop Chrome'],
  viewport: { width: 1366, height: 900 },
};
// Links and redirects do not depend on width or theme: run once, in desktop-light.
const ONCE = /live-once\.spec\.ts/;
const phone = { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } };

export default defineConfig({
  testDir: './tests/live',
  outputDir: '/tmp/eduscale-playwright/live',
  fullyParallel: true,
  workers: Number(process.env.LIVE_WORKERS ?? 4),
  retries: 1,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 15_000,
    launchOptions,
  },
  // The theme follows the system colour scheme.
  projects: [
    { name: 'desktop-light', use: { ...desktop, colorScheme: 'light' } },
    {
      name: 'desktop-dark',
      use: { ...desktop, colorScheme: 'dark' },
      testIgnore: ONCE,
    },
    {
      name: 'phone-light',
      use: { ...phone, colorScheme: 'light' },
      testIgnore: ONCE,
    },
    {
      name: 'phone-dark',
      use: { ...phone, colorScheme: 'dark' },
      testIgnore: ONCE,
    },
  ],
});
