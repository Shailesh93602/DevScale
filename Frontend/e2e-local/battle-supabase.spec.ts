import { expect, test, type Page } from '@playwright/test';
import {
  API,
  AUTH_URL,
  db,
  settle,
  signedInPage,
  userRow,
  type PgClient,
} from './helpers';

// REALTIME_TRANSPORT=supabase with no Realtime at all: the fake auth server refuses broadcasts and
// has no websocket, so both browsers run on the /live re-reads (deadline + 5 s poll) alone.
test.skip(
  process.env.QA_REALTIME !== 'supabase',
  'run with QA_REALTIME=supabase (run-local-stack.sh)',
);

const SECONDS_PER_QUESTION = 15;
/** The 5 s poll plus a request's own time; a gap above this means the poll stopped. */
const MAX_POLL_GAP_MS = 8_000;
/** Production budgets per 15 minutes (Backend/src/middlewares/apiRateLimit.ts). */
const GENERAL_BUDGET = 100;
const LIVE_READ_BUDGET = 600;
const LIVE_READ = /\/battles\/[^/]+\/live$|\/matchmaking\/status$/;

interface Traffic {
  requests: { at: number; method: string; path: string }[];
  statuses: number[];
  sockets: string[];
}

function record(page: Page): Traffic {
  const t: Traffic = { requests: [], statuses: [], sockets: [] };
  page.on('request', (r) => {
    if (!r.url().startsWith(API) || r.method() === 'OPTIONS') return;
    const path = new URL(r.url()).pathname.replace('/api/v1', '');
    t.requests.push({ at: Date.now(), method: r.method(), path });
  });
  page.on('response', (r) => {
    if (r.url().startsWith(API)) t.statuses.push(r.status());
  });
  page.on('websocket', (ws) => t.sockets.push(ws.url()));
  return t;
}

const broadcastsRefused = async () =>
  (
    (await (await fetch(`${AUTH_URL}/__test/broadcasts`)).json()) as {
      refused: number;
    }
  ).refused;

let client: PgClient;
let creator: Page;
let joiner: Page;
const traffic: Traffic[] = [];
let battleId: string;
const title = `QA Serverless Battle ${Date.now()}`;
const RATED = ['teststudent', 'battleplayer2'];
const gamesPlayed = async () =>
  (
    await client.query<{ games_played: number }>(
      'SELECT COALESCE(r.games_played, 0) AS games_played FROM "User" u LEFT JOIN "UserRating" r ON r.user_id = u.id WHERE u.username = ANY($1) ORDER BY u.username',
      [RATED],
    )
  ).rows.map((r) => r.games_played);
const battleStatus = async () =>
  (
    await client.query<{ status: string }>(
      'SELECT status FROM "Battle" WHERE id = $1',
      [battleId],
    )
  ).rows[0].status;
let gamesBefore: number[];
let refusedBefore: number;

test.describe
  .serial('serverless battle, two players, poll fallback only', () => {
  test.beforeAll(async ({ browser }) => {
    client = await db();
    gamesBefore = await gamesPlayed();
    refusedBefore = await broadcastsRefused();
    creator = (await signedInPage(browser, 'student')).page;
    joiner = (await signedInPage(browser, 'student2')).page;
    traffic.push(record(creator), record(joiner));
  });
  test.afterAll(async () => {
    await creator?.context().close();
    await joiner?.context().close();
    await client?.end();
  });

  test('create a 15 s-per-question battle through the wizard', async () => {
    await creator.goto('/battle-zone/create');
    await settle(creator);
    await creator.getByPlaceholder('Enter a catchy title').fill(title);
    const next = creator.getByRole('button', { name: 'Next', exact: true });
    await next.click();
    await creator.getByRole('combobox').first().click();
    await creator.getByRole('option', { name: 'QA E2E Roadmap' }).click();
    await expect(next).toBeEnabled();
    await next.click();
    await creator
      .getByRole('button', { name: /show advanced options/i })
      .click();
    await creator
      .getByLabel(/seconds per question/i)
      .fill(String(SECONDS_PER_QUESTION));
    await next.click();
    await creator
      .getByRole('button', { name: /create battle & load questions/i })
      .click();
    await creator.waitForURL(/\/battle-zone\/[0-9a-f-]{36}$/, {
      timeout: 30_000,
    });
    battleId = new URL(creator.url()).pathname.split('/').pop()!;
    const row = (
      await client.query<{ time_per_question: number }>(
        'SELECT time_per_question FROM "Battle" WHERE id = $1',
        [battleId],
      )
    ).rows[0];
    expect(row.time_per_question).toBe(SECONDS_PER_QUESTION);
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

    await creator.reload();
    await settle(creator);
    await creator.getByRole('button', { name: /join battle/i }).click();
    await creator.getByRole('button', { name: /open lobby/i }).click();
    await expect.poll(battleStatus).toBe('LOBBY');
    for (const p of [creator, joiner]) {
      await p.reload();
      await settle(p);
      await p.getByRole('button', { name: /mark as ready/i }).click();
    }
    await creator
      .getByRole('button', { name: /^start battle$/i })
      .click({ timeout: 30_000 });
    await expect.poll(battleStatus).toBe('IN_PROGRESS');
  });

  test('both answer every question on the poll alone; the battle completes once', async () => {
    test.setTimeout(600_000);
    const startedAt = Date.now();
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
        await expect(
          p
            .getByText(
              /Correct! \+\d+ points|Incorrect — 0 points|Final results are in/,
            )
            .first(),
        ).toBeVisible();
      }
    }
    await expect.poll(battleStatus, { timeout: 60_000 }).toBe('COMPLETED');
    const finishedAt = Date.now();

    const parts = (
      await client.query<{ score: number; correct_count: number }>(
        'SELECT p.score, p.correct_count FROM "BattleParticipant" p JOIN "User" u ON u.id = p.user_id WHERE p.battle_id = $1 ORDER BY u.username DESC',
        [battleId],
      )
    ).rows;
    expect(parts[0].correct_count).toBe(questions.length);
    expect(parts[0].score).toBeGreaterThan(0);
    expect(parts[1].correct_count).toBe(0);
    await expect(
      creator.getByText('You Won!', { exact: false }).first(),
    ).toBeVisible({ timeout: 30_000 });
    await expect(joiner.getByText('Battle Complete!').first()).toBeVisible();
    expect(await gamesPlayed(), 'Elo applied exactly once per player').toEqual(
      gamesBefore.map((g) => g + 1),
    );

    // The server tried to hint and was refused; nothing reached a socket server.
    expect(await broadcastsRefused()).toBeGreaterThan(refusedBefore);
    for (const [i, t] of traffic.entries()) {
      const who = i === 0 ? 'creator' : 'joiner';
      expect(
        t.sockets.filter((u) => u.includes('/socket.io')),
        who,
      ).toEqual([]);
      expect(t.requests.filter((r) => r.path.startsWith('/socket.io'))).toEqual(
        [],
      );
      expect(
        t.statuses.filter((s) => s === 429),
        `${who}: no 429`,
      ).toEqual([]);

      const reads = t.requests.filter(
        (r) => r.method === 'GET' && LIVE_READ.test(r.path),
      );
      const during = reads
        .map((r) => r.at)
        .filter((at) => at >= startedAt && at <= finishedAt);
      const gaps = during.slice(1).map((at, k) => at - during[k]);
      expect(Math.max(...gaps), `${who}: /live re-read gap`).toBeLessThan(
        MAX_POLL_GAP_MS,
      );

      const general = t.requests.length - reads.length;
      console.log(
        `${who}: ${reads.length} live reads, ${general} other requests in the session, ${during.length} reads in ${Math.round((finishedAt - startedAt) / 1000)} s of play`,
      );
      expect(general, `${who}: general budget`).toBeLessThan(GENERAL_BUDGET);
      expect(reads.length, `${who}: live-read budget`).toBeLessThan(
        LIVE_READ_BUDGET,
      );
    }
  });
});
