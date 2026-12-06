import { expect, test } from '@playwright/test';
import { api, db, settle, signedInPage, userRow } from './helpers';

// The local stack has no GEMINI_API_KEY and no SECRET_ENCRYPTION_KEY: the AI provider is
// skipped, not mocked. These assert every AI surface degrades honestly instead of crashing.
test('settings explains that keys cannot be saved on this deployment', async ({
  browser,
}) => {
  const { page, problems } = await signedInPage(browser, 'student');
  await page.goto('/settings');
  await settle(page);
  await expect(page.getByText(/saving api keys is unavailable/i)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save key' })).toBeDisabled();
  expect(problems.failedResponses).toEqual([]);
  await page.context().close();
});

test('tutor, hints and code review answer with a clear error, never a 500 or a 401', async ({
  browser,
}) => {
  const { page, token } = await signedInPage(browser, 'student');
  const client = await db();
  const me = await userRow(client, 'student');
  const challenge = (
    await client.query<{ id: string }>(
      `SELECT id FROM "Challenge" WHERE title = 'QA E2E Two Sum'`,
    )
  ).rows[0];
  const sub = (
    await client.query<{ id: string }>(
      `INSERT INTO "ChallengeSubmission" (id, challenge_id, user_id, code, language, status, runtime_ms, memory_used_kb, score, created_at, updated_at)
     VALUES (gen_random_uuid(), $1, $2, 'function f(){}', 'javascript', 'ACCEPTED', 1, 1, 0, now(), now()) RETURNING id`,
      [challenge.id, me.id],
    )
  ).rows[0];

  const calls = [
    await api(page, token, 'POST', '/tutor/ask', {
      question: 'What is a hash table?',
    }),
    await api(page, token, 'POST', '/tutor/hint', {
      challengeId: challenge.id,
      level: 1,
    }),
    await api(page, token, 'POST', `/code-reviews/challenge/${sub.id}`),
  ];
  for (const res of calls) {
    const body = await res.json();
    expect(
      [400, 402, 403, 422, 429, 503],
      `${res.url()} → ${res.status()} ${body.message}`,
    ).toContain(res.status());
    expect(String(body.message ?? '')).not.toMatch(
      /circular|undefined|\.env|stack/i,
    );
  }
  await client.end();
  await page.context().close();
});
