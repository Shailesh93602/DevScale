import fs from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

// Logged-in E2E against the local stack; start it with Backend/qa/local-stack/run-local-stack.sh.
const chromium = process.env.CHROMIUM_PATH;
const launchOptions =
  chromium && fs.existsSync(chromium) ? { executablePath: chromium } : {};

export default defineConfig({
  testDir: './e2e-local',
  outputDir: '/tmp/eduscale-playwright/local',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:3401',
    viewport: { width: 1366, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 20_000,
    launchOptions,
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1366, height: 900 },
      },
    },
  ],
});
