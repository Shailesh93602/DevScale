import { expect, test } from '@playwright/test';
import { db, settle, signedInPage, userRow, type PgClient } from './helpers';

// Student learning flows, each asserting the row the action should write.
let client: PgClient;
let ids: { roadmap: string; subject: string; topic: string; challenge: string };

test.beforeAll(async () => {
  client = await db();
  const one = async (sql: string) =>
    (await client.query<{ id: string }>(sql)).rows[0].id;
  ids = {
    roadmap: await one(
      `SELECT id FROM "Roadmap" WHERE title = 'QA E2E Roadmap'`,
    ),
    subject: await one(
      `SELECT id FROM "Subject" WHERE title = 'QA E2E Subject'`,
    ),
    topic: await one(`SELECT id FROM "Topic" WHERE title = 'QA E2E Topic'`),
    challenge: await one(
      `SELECT id FROM "Challenge" WHERE title = 'QA E2E Two Sum'`,
    ),
  };
});
test.afterAll(async () => client.end());

test('like, bookmark and enrol in a roadmap; the counts survive enrolling', async ({
  browser,
}) => {
  const { page, problems } = await signedInPage(browser, 'student2');
  const me = await userRow(client, 'student2');
  await client.query('DELETE FROM "Like" WHERE user_id = $1', [me.id]);
  await client.query('DELETE FROM "UserRoadmap" WHERE user_id = $1', [me.id]);

  await page.goto(`/career-roadmap/${ids.roadmap}`);
  await settle(page);
  const like = page.getByRole('button', { name: /like roadmap/i });
  const before = Number((await like.innerText()).trim());
  await page.getByRole('button', { name: 'Like roadmap' }).click();
  await expect(like).toHaveText(String(before + 1));
  await page.getByRole('button', { name: 'Enroll Now' }).click();
  await expect(page.getByText('Enrolled', { exact: true })).toBeVisible();
  await expect(like, 'like count after enrolling').toHaveText(
    String(before + 1),
  );

  const likes = await client.query(
    'SELECT 1 FROM "Like" WHERE user_id = $1 AND roadmap_id = $2',
    [me.id, ids.roadmap],
  );
  expect(likes.rows).toHaveLength(1);
  const enrolled = await client.query(
    'SELECT 1 FROM "UserRoadmap" WHERE user_id = $1 AND roadmap_id = $2',
    [me.id, ids.roadmap],
  );
  expect(enrolled.rows).toHaveLength(1);
  expect(problems.pageErrors).toEqual([]);
  await page.context().close();
});

test('mark a topic complete and pass its quiz', async ({ browser }) => {
  const { page, problems } = await signedInPage(browser, 'student');
  const me = await userRow(client, 'student');
  await client.query('DELETE FROM "QuizSubmission" WHERE user_id = $1', [
    me.id,
  ]);
  await client.query('DELETE FROM "UserProgress" WHERE user_id = $1', [me.id]);

  await page.goto(`/resources/${ids.subject}?roadmapId=${ids.roadmap}`);
  await settle(page);
  await page.getByRole('button', { name: 'Mark as Completed' }).click();
  await expect
    .poll(
      async () =>
        (
          await client.query(
            'SELECT 1 FROM "UserProgress" WHERE user_id = $1 AND topic_id = $2 AND is_completed',
            [me.id, ids.topic],
          )
        ).rows.length,
    )
    .toBe(1);

  await page.getByRole('button', { name: 'Quiz' }).click();
  const answers = (
    await client.query<{ correct_answer: string }>(
      `SELECT q.correct_answer FROM "Question" q JOIN "Quiz" z ON z.id = q.quiz_id WHERE z.topic_id = $1`,
      [ids.topic],
    )
  ).rows;
  // The radios are visually hidden inside animated labels.
  for (const a of answers) {
    await page
      .getByRole('radio', { name: a.correct_answer, exact: true })
      .check({ force: true });
  }
  await page.getByRole('button', { name: 'Submit Quiz' }).click();
  await expect
    .poll(
      async () =>
        (
          await client.query<{ score: number }>(
            'SELECT score FROM "QuizSubmission" WHERE user_id = $1',
            [me.id],
          )
        ).rows[0]?.score,
    )
    .toBeGreaterThan(0);
  expect(problems.pageErrors).toEqual([]);
  await page.context().close();
});

test('coding challenge: editor loads, and Run fails honestly without an executor', async ({
  browser,
}) => {
  // Judge0 is a metered external service and is not configured locally; the backend answers 503.
  const { page, problems } = await signedInPage(browser, 'student');
  await page.goto(`/coding-challenges/${ids.challenge}`);
  await settle(page);
  await expect(page.locator('.monaco-editor').first()).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole('button', { name: 'Run Code' }).click();
  const runOutput = page.getByRole('tabpanel', { name: 'Case 1' });
  await expect(runOutput).toContainText(/not available|unavailable/i, {
    timeout: 30_000,
  });
  await expect(runOutput).not.toContainText(/circular|\.env/i);
  await page.waitForTimeout(1500);
  expect(new URL(page.url()).pathname, 'still signed in on the challenge').toBe(
    `/coding-challenges/${ids.challenge}`,
  );
  expect(problems.pageErrors).toEqual([]);
  await page.context().close();
});

test('edit profile saves to the database', async ({ browser }) => {
  const { page, problems } = await signedInPage(browser, 'student');
  const bio = `QA bio ${Date.now()}`;
  await page.goto('/profile/edit');
  await settle(page);
  await page
    .getByRole('textbox', { name: 'Specialization / Role' })
    .fill('Backend Engineer');
  await page.getByRole('textbox', { name: 'About Yourself (Bio)' }).fill(bio);
  await page.getByRole('button', { name: 'Save Profile' }).click();
  await expect
    .poll(
      async () =>
        (
          await client.query<{ bio: string }>(
            'SELECT bio FROM "User" WHERE supabase_id = $1',
            ['00000000-0000-4000-8000-000000000001'],
          )
        ).rows[0].bio,
    )
    .toBe(bio);
  await page.goto('/profile');
  await expect(page.locator('main').first()).toContainText(bio);
  expect(problems.pageErrors).toEqual([]);
  await page.context().close();
});

test('a student is not offered roadmap creation (the API refuses it)', async ({
  browser,
}) => {
  const { page } = await signedInPage(browser, 'student');
  await page.goto('/career-roadmap?create=true');
  await settle(page);
  await expect(
    page.getByRole('dialog', { name: 'Create New Roadmap' }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: /create roadmap/i }),
  ).toHaveCount(0);
  await page.goto('/career-roadmap/roadmaps');
  await settle(page);
  await expect(
    page.getByRole('button', { name: /create roadmap/i }),
  ).toHaveCount(0);
  await page.context().close();
});

test('a moderator creates a roadmap through the dialog', async ({
  browser,
}) => {
  const { page, problems } = await signedInPage(browser, 'moderator');
  const title = `QA Created Roadmap ${Date.now()}`;
  await page.goto('/career-roadmap?create=true');
  const dialog = page.getByRole('dialog', { name: 'Create New Roadmap' });
  await dialog.getByRole('textbox', { name: 'Title *' }).fill(title);
  await dialog.getByRole('combobox').first().click();
  await page.getByRole('option').first().click();
  await dialog
    .getByRole('textbox', { name: 'Description *' })
    .fill('A roadmap created by the local QA suite.');
  await dialog.getByRole('spinbutton', { name: 'Estimated Hours *' }).fill('5');
  await dialog.getByRole('button', { name: 'Add Concept' }).click();
  await dialog
    .getByRole('combobox')
    .filter({ hasText: 'Select main concept' })
    .click();
  await page.getByRole('option').first().click();
  await dialog.getByRole('button', { name: 'Create Roadmap' }).click();
  await expect
    .poll(
      async () =>
        (
          await client.query('SELECT 1 FROM "Roadmap" WHERE title = $1', [
            title,
          ])
        ).rows.length,
      { timeout: 20_000 },
    )
    .toBe(1);
  expect(problems.pageErrors).toEqual([]);
  await page.context().close();
});
