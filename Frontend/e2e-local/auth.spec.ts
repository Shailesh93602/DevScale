import { expect, test } from '@playwright/test';
import { sessionFor, settle, signedInPage, watch } from './helpers';

const PASSWORD = 'local-qa-password'; // fake auth's shared local password

test.describe('auth', () => {
  test('sign in through the form lands on the callback page', async ({
    page,
  }) => {
    await sessionFor('student'); // registers the identity with fake auth
    const problems = watch(page);
    await page.goto('/settings');
    await expect(page).toHaveURL(/\/auth\/login\?callbackUrl=%2Fsettings/);
    await page.fill('#login-email', 'student@qa.example.com');
    await page.fill('#login-password', PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForURL('**/settings');
    await expect(page.locator('h1').first()).toBeVisible();
    expect(problems.pageErrors).toEqual([]);
  });

  test('a wrong password shows an error and stays on login', async ({
    page,
  }) => {
    await sessionFor('student');
    await page.goto('/auth/login');
    await page.fill('#login-email', 'student@qa.example.com');
    await page.fill('#login-password', 'not-the-password');
    await page.click('button[type="submit"]');
    await expect(page.getByText(/invalid credentials/i)).toBeVisible();
    await expect(page).toHaveURL(/\/auth\/login/);
  });

  test('register sends the visitor to verify-email', async ({ page }) => {
    await page.goto('/auth/register');
    await page.fill('#register-first-name', 'New');
    await page.fill('#register-last-name', 'Person');
    await page.fill('#register-email', `new-${Date.now()}@qa.example.com`);
    // A throwaway local test user: generated per run so no fixed credential lives in the repo.
    const password = `Aa1!${crypto.randomUUID()}`;
    await page.fill('#register-password', password);
    await page.fill('#register-confirm-password', password);
    await page.click('button[type="submit"]');
    await page.waitForURL('**/auth/verify-email');
    await expect(page.locator('main').first()).toContainText(/email/i);
  });

  test('forgot password confirms the request', async ({ page }) => {
    await page.goto('/auth/forgot-password');
    await page
      .getByRole('textbox', { name: /email/i })
      .fill('student@qa.example.com');
    await page.getByRole('button', { name: /reset password/i }).click();
    await expect(page.locator('main').first()).toContainText(
      /check|sent|inbox|email/i,
    );
  });

  test('signed-in visitors are sent from /auth/login to the dashboard', async ({
    browser,
  }) => {
    const { page } = await signedInPage(browser, 'student');
    await page.goto('/auth/login');
    await expect(page).toHaveURL(/\/dashboard/);
    await page.context().close();
  });

  test('logout ends the session', async ({ browser }) => {
    const { page } = await signedInPage(browser, 'student');
    await page.goto('/dashboard');
    await settle(page);
    await page.goto('/logout');
    await page.waitForURL('**/auth/login**');
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/auth\/login\?callbackUrl=%2Fdashboard/);
    await page.context().close();
  });

  test('a student is turned away from /admin', async ({ browser }) => {
    const { page } = await signedInPage(browser, 'student');
    await page.goto('/admin');
    await expect(page).toHaveURL(/\/dashboard\?error=access_denied/);
    await page.context().close();
  });
});
