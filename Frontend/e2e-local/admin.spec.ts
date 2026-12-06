import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  api,
  db,
  settle,
  signedInPage,
  userRow,
  type PgClient,
} from './helpers';

// Admin console and moderation, end to end: each action is asserted in the database.
let client: PgClient;
test.beforeAll(async () => {
  client = await db();
});
test.afterAll(async () => client.end());

const auditRows = async (action: string, entityId: string) =>
  (
    await client.query(
      'SELECT 1 FROM "AdminAuditLog" WHERE action = $1 AND entity_id = $2',
      [action, entityId],
    )
  ).rows.length;

test('overview shows the real platform counts', async ({ browser }) => {
  const { page, problems } = await signedInPage(browser, 'admin');
  const count = async (sql: string) =>
    Number((await client.query<{ n: string }>(sql)).rows[0].n);
  const users = await count('SELECT count(*) n FROM "User"');
  const articles = await count(
    `SELECT count(*) n FROM "Article" WHERE status = 'APPROVED'`,
  );
  await page.goto('/admin');
  await settle(page);
  const card = (label: string) =>
    page
      .locator('div')
      .filter({ has: page.getByText(label, { exact: true }) })
      .last();
  await expect(card('Total Users')).toContainText(String(users));
  await expect(card('Articles')).toContainText(String(articles));
  expect(articles, 'fixture has a published article').toBeGreaterThan(0);
  expect(problems.failedResponses).toEqual([]);
  await page.context().close();
});

test('student writes an article; admin approves it from the console; it is audited', async ({
  browser,
}) => {
  const student = await signedInPage(browser, 'student');
  const me = await userRow(client, 'student');
  const topic = (
    await client.query<{ id: string; title: string }>(
      `SELECT id, title FROM "Topic" WHERE title = 'QA E2E Topic'`,
    )
  ).rows[0];
  const body = `QA article body ${Date.now()}`;

  await student.page.goto('/articles');
  await settle(student.page);
  await student.page.getByRole('button', { name: 'Write an Article' }).click();
  await expect(
    student.page.getByRole('heading', { name: topic.title }),
  ).toBeVisible();
  const href = await student.page
    .getByRole('link', { name: 'Add Article' })
    .first()
    .getAttribute('href');
  await student.page.goto(href!);
  await student.page
    .getByRole('textbox', { name: 'Resource content' })
    .fill(body);
  await student.page.getByRole('button', { name: 'Save Resource' }).click();
  await expect
    .poll(
      async () =>
        (
          await client.query<{ status: string }>(
            'SELECT status FROM "Article" WHERE author_id = $1 AND content LIKE $2',
            [me.id, `%${body}%`],
          )
        ).rows[0]?.status,
    )
    .toBe('PENDING');
  const articleId = (
    await client.query<{ id: string }>(
      'SELECT id FROM "Article" WHERE content LIKE $1',
      [`%${body}%`],
    )
  ).rows[0].id;
  await student.page.context().close();

  const admin = await signedInPage(browser, 'admin');
  await admin.page.goto('/admin');
  await settle(admin.page);
  await admin.page.getByRole('tab', { name: /moderation/i }).click();
  const row = admin.page
    .locator('div.divide-y > div')
    .filter({ hasText: 'teststudent' })
    .first();
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Approve' }).click();
  await expect
    .poll(
      async () =>
        (
          await client.query<{ status: string }>(
            'SELECT status FROM "Article" WHERE id = $1',
            [articleId],
          )
        ).rows[0].status,
    )
    .toBe('APPROVED');
  expect(await auditRows('UPDATE_ARTICLE_STATUS', articleId)).toBe(1);

  await admin.page.getByRole('tab', { name: /audit log/i }).click();
  await expect(
    admin.page.getByText(/UPDATE_ARTICLE_STATUS/).first(),
  ).toBeVisible();
  expect(admin.problems.pageErrors).toEqual([]);
  await admin.page.context().close();
});

test('admin changes a role and deletes a user; both are audited', async ({
  browser,
}) => {
  // A throwaway account: its first API call creates the row as a STUDENT.
  const sub = crypto.randomUUID();
  const email = `throwaway-${sub.slice(0, 8)}@qa.example.com`;
  const visitor = await signedInPage(browser, { sub, email });
  await visitor.page.goto('/dashboard');
  await settle(visitor.page);
  await visitor.page.context().close();
  const target = (
    await client.query<{ id: string; username: string }>(
      'SELECT id, username FROM "User" WHERE supabase_id = $1',
      [sub],
    )
  ).rows[0];
  expect(target, 'first visit created the user row').toBeTruthy();

  const { page, problems } = await signedInPage(browser, 'admin');
  await page.goto('/admin');
  await settle(page);
  await page.getByRole('tab', { name: /users/i }).click();
  await page
    .getByPlaceholder('Search by name, email, username…')
    .fill(target.username);
  const row = page.getByRole('row').filter({ hasText: email });
  await expect(row).toHaveCount(1);

  await row.getByRole('combobox').click();
  await page.getByRole('option', { name: 'MODERATOR' }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Change role' })
    .click();
  await expect
    .poll(
      async () =>
        (
          await client.query<{ name: string }>(
            'SELECT r.name FROM "User" u JOIN roles r ON r.id = u.role_id WHERE u.id = $1',
            [target.id],
          )
        ).rows[0].name,
    )
    .toBe('MODERATOR');
  await expect
    .poll(() => auditRows('UPDATE_USER_ROLE', target.id))
    .toBeGreaterThan(0);

  await row.getByRole('button', { name: /^Delete / }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Delete user' })
    .click();
  await expect
    .poll(
      async () =>
        (await client.query('SELECT 1 FROM "User" WHERE id = $1', [target.id]))
          .rows.length,
    )
    .toBe(0);
  await expect.poll(() => auditRows('DELETE_USER', target.id)).toBe(1);
  expect(problems.pageErrors).toEqual([]);
  await page.context().close();
});

test('a student is refused every admin API route', async ({ browser }) => {
  const { page, token } = await signedInPage(browser, 'student');
  for (const route of [
    '/admin/dashboard/metrics',
    '/admin/users',
    '/admin/roles',
    '/admin/audit/logs',
    '/articles/moderation/queue',
  ]) {
    const res = await api(page, token, 'GET', route);
    expect(res.status(), route).toBe(403);
  }
  await page.context().close();
});
