import { expect, test, type Page } from '@playwright/test';
import { db, settle, signedInPage, userRow, type PgClient } from './helpers';

// A created battle played by two browsers against the backend's own Socket.io server.
// Production (Vercel) has no Socket.io host, so this flow only works locally today.
test.skip(
  process.env.QA_REALTIME === 'supabase',
  'Socket.io transport; battle-supabase.spec.ts covers QA_REALTIME=supabase',
);
let client: PgClient;
let creator: Page;
let joiner: Page;
let battleId: string;
const title = `QA Battle ${Date.now()}`;
const RATED = ['teststudent', 'battleplayer2'];
const gamesPlayed = async () =>
  (
    await client.query<{ username: string; games_played: number }>(
      'SELECT u.username, COALESCE(r.games_played, 0) AS games_played FROM "User" u LEFT JOIN "UserRating" r ON r.user_id = u.id WHERE u.username = ANY($1) ORDER BY u.username',
      [RATED],
    )
  ).rows.map((r) => r.games_played);
let gamesBefore: number[];

test.describe.serial('created battle, two players', () => {
  test.beforeAll(async ({ browser }) => {
    client = await db();
    gamesBefore = await gamesPlayed();
    creator = (await signedInPage(browser, 'student')).page;
    joiner = (await signedInPage(browser, 'student2')).page;
  });
  test.afterAll(async () => {
    await creator?.context().close();
    await joiner?.context().close();
    await client?.end();
  });

  test('create through the four-step wizard', async () => {
    await creator.goto('/battle-zone/create');
    await settle(creator);
    await creator.getByPlaceholder('Enter a catchy title').fill(title);
    const next = creator.getByRole('button', { name: 'Next', exact: true });
    await next.click();
    await creator.getByRole('combobox').first().click();
    await creator.getByRole('option', { name: 'QA E2E Roadmap' }).click();
    await expect(next).toBeEnabled();
    await next.click();
    await next.click();
    await creator
      .getByRole('button', { name: /create battle & load questions/i })
      .click();
    await creator.waitForURL(/\/battle-zone\/[0-9a-f-]{36}$/, {
      timeout: 30_000,
    });
    battleId = new URL(creator.url()).pathname.split('/').pop()!;
    const row = (
      await client.query<{ title: string; status: string }>(
        'SELECT title, status FROM "Battle" WHERE id = $1',
        [battleId],
      )
    ).rows[0];
    expect(row.title).toContain(title);
    const qs = await client.query(
      'SELECT 1 FROM "BattleQuestion" WHERE battle_id = $1',
      [battleId],
    );
    expect(qs.rows.length).toBeGreaterThan(0);
  });

  test('second player joins; lobby, ready and start', async () => {
    await joiner.goto(`/battle-zone/${battleId}`);
    await settle(joiner);
    await joiner.getByRole('button', { name: /join/i }).first().click();
    const me = await userRow(client, 'student2');
    await expect
      .poll(
        async () =>
          (
            await client.query(
              'SELECT 1 FROM "BattleParticipant" WHERE battle_id = $1 AND user_id = $2',
              [battleId, me.id],
            )
          ).rows.length,
      )
      .toBe(1);

    // Creating does not seat the creator; they join like anyone else.
    await creator.reload();
    await settle(creator);
    await creator.getByRole('button', { name: /join battle/i }).click();
    await creator.getByRole('button', { name: /open lobby/i }).click();
    await expect
      .poll(
        async () =>
          (
            await client.query<{ status: string }>(
              'SELECT status FROM "Battle" WHERE id = $1',
              [battleId],
            )
          ).rows[0].status,
      )
      .toBe('LOBBY');
    for (const p of [creator, joiner]) {
      await p.reload();
      await settle(p);
      await p.getByRole('button', { name: /mark as ready/i }).click();
    }
    await creator
      .getByRole('button', { name: /^start battle$/i })
      .click({ timeout: 30_000 });
    await expect
      .poll(
        async () =>
          (
            await client.query<{ status: string }>(
              'SELECT status FROM "Battle" WHERE id = $1',
              [battleId],
            )
          ).rows[0].status,
      )
      .toBe('IN_PROGRESS');
  });

  test('both answer every question; the battle completes once and scores are saved', async () => {
    test.setTimeout(600_000);
    const questions = (
      await client.query<{
        question: string;
        options: string[];
        correct_answer: number;
      }>(
        'SELECT question, options, correct_answer FROM "BattleQuestion" WHERE battle_id = $1 ORDER BY "order"',
        [battleId],
      )
    ).rows;
    for (const q of questions) {
      for (const [p, right] of [
        [creator, true],
        [joiner, false],
      ] as const) {
        await expect(p.getByText(q.question)).toBeVisible({ timeout: 60_000 });
        const pick = right
          ? q.correct_answer
          : (q.correct_answer + 1) % q.options.length;
        const label = q.options[pick].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        await p
          .getByRole('button', { name: new RegExp(`^[A-D]\\s*${label}$`) })
          .click();
        await p.getByRole('button', { name: /submit answer/i }).click();
        // After the last answer the page may go straight to the results.
        await expect(
          p
            .getByText(
              /Correct! \+\d+ points|Incorrect — 0 points|Final results are in/,
            )
            .first(),
        ).toBeVisible();
      }
    }
    await expect
      .poll(
        async () =>
          (
            await client.query<{ status: string }>(
              'SELECT status FROM "Battle" WHERE id = $1',
              [battleId],
            )
          ).rows[0].status,
        { timeout: 60_000 },
      )
      .toBe('COMPLETED');
    const parts = (
      await client.query<{ score: number; correct_count: number }>(
        'SELECT p.score, p.correct_count FROM "BattleParticipant" p JOIN "User" u ON u.id = p.user_id WHERE p.battle_id = $1 ORDER BY u.username DESC',
        [battleId],
      )
    ).rows;
    // teststudent answered everything right, battleplayer2 everything wrong.
    expect(parts[0].correct_count).toBe(questions.length);
    expect(parts[0].score).toBeGreaterThan(0);
    expect(parts[1].correct_count).toBe(0);
    await expect(
      creator.getByText('You Won!', { exact: false }).first(),
    ).toBeVisible({
      timeout: 30_000,
    });
    await expect(joiner.getByText('Battle Complete!').first()).toBeVisible();
    expect(await gamesPlayed(), 'Elo applied exactly once per player').toEqual(
      gamesBefore.map((g) => g + 1),
    );
  });
});
