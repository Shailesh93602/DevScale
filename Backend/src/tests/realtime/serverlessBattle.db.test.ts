// REALTIME_TRANSPORT=supabase through the real battle routes on a local Postgres.
// Redlock throws here on purpose: the serverless path must never reach it.
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  jest,
} from '@jest/globals';
import type { NextFunction, Request, Response } from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const redlockCalls: unknown[] = [];
jest.mock('../../services/cacheService.js', () => ({
  redlock: {
    acquire: async (...args: unknown[]) => {
      redlockCalls.push(args);
      throw new Error(
        'Redlock must not be used with REALTIME_TRANSPORT=supabase'
      );
    },
  },
  redis: {
    call: async () => 'OK',
    quit: async () => undefined,
    disconnect: () => undefined,
    on: () => undefined,
    status: 'end',
  },
  getCache: async () => null,
  setCache: async () => undefined,
  getCached: () => null,
  setCached: () => undefined,
  invalidatePattern: () => undefined,
}));

const pass = (_req: Request, _res: Response, next: NextFunction) => next();
jest.mock('../../middlewares/battleRateLimiter', () => ({
  battleCreationLimiter: pass,
  battleJoinLimiter: pass,
  battleSubmissionLimiter: pass,
}));

jest.mock('../../middlewares/authMiddleware', () => {
  const asUser = (req: Request) => {
    const id = req.headers['x-test-user'];
    if (typeof id === 'string') {
      (req as unknown as { user: unknown }).user = { id, username: id };
    }
  };
  return {
    authMiddleware: (req: Request, _res: Response, next: NextFunction) => {
      asUser(req);
      next();
    },
    optionalAuthMiddleware: (
      req: Request,
      _res: Response,
      next: NextFunction
    ) => {
      asUser(req);
      next();
    },
  };
});

import express from 'express';
import prisma from '../../lib/prisma';
import battleRouter from '../../routes/battleRoutes';
import { errorHandler } from '../../middlewares/errorHandler';
import { BattleRepository } from '../../repositories/battleRepository';
import { hintPublisher } from '../../services/realtime/hintPublisher';
import { finalizeBattleServerless } from '../../services/realtime/serverlessBattle';
import { START_DELAY_MS } from '../../services/realtime/battleClock';
import {
  assertConnectedToTestDatabase,
  assertTestDatabaseUrl,
} from '../helpers/assertTestDatabase.js';

assertTestDatabaseUrl(process.env.DATABASE_URL);
jest.setTimeout(60_000);

const TIME_LIMIT_S = 10;
const repo = new BattleRepository();
const tag = `rtsl-${Date.now()}`;
const userIds: string[] = [];

// Moves the server clock forward without waiting; Date.now() keeps ticking underneath.
const realNow = Date.now.bind(Date);
let skewMs = 0;
jest.spyOn(Date, 'now').mockImplementation(() => realNow() + skewMs);

const hints: { topic: string; reason: unknown }[] = [];
jest.spyOn(hintPublisher, 'send').mockImplementation(async (messages) => {
  for (const m of messages)
    hints.push({ topic: m.topic, reason: m.payload.reason });
  return true;
});

const app = express();
app.use(express.json());
app.use('/battles', battleRouter);
app.use(errorHandler);
let server: Server;
let base = '';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- response bodies are asserted field by field
type Body = { success: boolean; message: string; data: any };
async function call(
  method: string,
  path: string,
  user: string | null,
  body?: unknown
): Promise<{ status: number; body: Body }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(user ? { 'x-test-user': user } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Body };
}

async function makeUsers(n: number): Promise<string[]> {
  const start = userIds.length;
  const made = await Promise.all(
    Array.from({ length: n }, (_, i) =>
      prisma.user.create({
        data: {
          supabase_id: `${tag}-${start + i}`,
          email: `${tag}-${start + i}@test.com`,
          username: `${tag}-${start + i}`,
          first_name: 'Rt',
          last_name: 'Player',
        },
      })
    )
  );
  userIds.push(...made.map((u) => u.id));
  return made.map((u) => u.id);
}

async function makeBattle(creator: string, seats = 2, questions = 3) {
  const battle = await repo.createBattle({
    title: `Serverless ${tag}`,
    type: 'QUICK' as never,
    difficulty: 'EASY' as never,
    max_participants: seats,
    total_questions: questions,
    time_per_question: TIME_LIMIT_S,
    points_per_question: 100,
    user_id: creator,
    pool_questions: Array.from({ length: questions }, (_, i) => ({
      source_quiz_question_id: null,
      source_challenge_id: null,
      question: `Q${i + 1}?`,
      options: ['a', 'b', 'c', 'd'],
      correct_answer: 1,
      explanation: null,
      points: 100,
      time_limit: TIME_LIMIT_S,
    })),
  });
  const qs = await prisma.battleQuestion.findMany({
    where: { battle_id: battle.id },
    orderBy: { order: 'asc' },
  });
  return { id: battle.id, questionIds: qs.map((q) => q.id) };
}

/** Join, open the lobby, ready both, start; returns the instant question 0 opens. */
async function startedBattle(a: string, b: string, questions = 3) {
  const battle = await makeBattle(a, 2, questions);
  for (const u of [a, b])
    expect((await call('POST', `/battles/${battle.id}/join`, u)).status).toBe(
      200
    );
  expect((await call('POST', `/battles/${battle.id}/lobby`, a)).status).toBe(
    200
  );
  for (const u of [a, b])
    expect((await call('POST', `/battles/${battle.id}/ready`, u)).status).toBe(
      200
    );
  const before = Date.now();
  expect((await call('POST', `/battles/${battle.id}/start`, a)).status).toBe(
    200
  );
  const row = await prisma.battle.findUniqueOrThrow({
    where: { id: battle.id },
  });
  const opensAt = row.start_time!.getTime();
  expect(opensAt - before).toBeGreaterThanOrEqual(START_DELAY_MS);
  return { ...battle, opensAt };
}

const answer = (
  user: string,
  battleId: string,
  questionId: string,
  option: number,
  claimedMs = 0
) =>
  call('POST', '/battles/answer', user, {
    battle_id: battleId,
    question_id: questionId,
    selected_option: option,
    time_taken_ms: claimedMs,
  });

/** Sets the clock to `offsetMs` after `instant`. */
const at = (instant: number, offsetMs: number) => {
  skewMs += instant + offsetMs - Date.now();
};

beforeAll(async () => {
  await prisma.$connect();
  await assertConnectedToTestDatabase(prisma);
  process.env.REALTIME_TRANSPORT = 'supabase';
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
});

beforeEach(() => {
  hints.length = 0;
  skewMs = 0;
});

afterAll(async () => {
  delete process.env.REALTIME_TRANSPORT;
  await new Promise<void>((r) => server.close(() => r()));
  if (userIds.length) {
    await prisma.battle.deleteMany({ where: { user_id: { in: userIds } } });
    await prisma.userRating.deleteMany({ where: { user_id: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
  await prisma.$disconnect();
});

describe('two-player battle with no long-lived server', () => {
  it('plays start → deadline-driven questions → one completion, scored on the server clock', async () => {
    const [alpha, bravo] = await makeUsers(2);
    const b = await startedBattle(alpha, bravo);
    const [q0, q1, q2] = b.questionIds;
    expect(hints.map((h) => h.reason)).toEqual([
      'joined',
      'joined',
      'lobby',
      'ready',
      'ready',
      'started',
    ]);
    expect(new Set(hints.map((h) => h.topic))).toEqual(
      new Set([`eduscale:battle:${b.id}`])
    );
    const seats = await prisma.battleParticipant.findMany({
      where: { battle_id: b.id },
    });
    expect(seats.map((s) => s.status)).toEqual(['PLAYING', 'PLAYING']);

    // Countdown: nothing is open yet, and the snapshot says when to look again.
    let live = await call('GET', `/battles/${b.id}/live`, bravo);
    expect(live.body.data).toMatchObject({
      status: 'IN_PROGRESS',
      current_question_index: -1,
      question: null,
      next_check_at: b.opensAt,
    });
    const early = await answer(alpha, b.id, q0, 1);
    expect(early.status).toBe(409);
    expect(early.body.message).toMatch(/not open yet/);

    // Question 0, 5.5 s in. Alpha claims 0 ms; the server measures ~5.5 s (fraction 0.55 → ×1).
    at(b.opensAt, 5_500);
    live = await call('GET', `/battles/${b.id}/live`, alpha);
    expect(live.body.data.current_question_index).toBe(0);
    expect(live.body.data.question).toMatchObject({
      id: q0,
      ends_at: b.opensAt + TIME_LIMIT_S * 1000,
      time_limit: TIME_LIMIT_S,
    });
    const a0 = await answer(alpha, b.id, q0, 1, 0);
    expect(a0.status).toBe(200);
    expect(a0.body.data).toMatchObject({
      is_correct: true,
      points_earned: 100,
    });
    const b0 = await answer(bravo, b.id, q0, 2);
    expect(b0.body.data).toMatchObject({ is_correct: false, points_earned: 0 });
    const row0 = await prisma.battleAnswer.findFirstOrThrow({
      where: { question_id: q0, user_id: alpha },
    });
    expect(row0.time_taken_ms).toBeGreaterThanOrEqual(5_500);
    expect(row0.time_taken_ms).toBeLessThan(7_500);
    expect((await answer(alpha, b.id, q1, 1)).status).toBe(409); // q1 not open

    // Question 1 opens when q0's window closes: no timer fired, the read computes it.
    at(b.opensAt, TIME_LIMIT_S * 1000 + 1_000);
    live = await call('GET', `/battles/${b.id}/live`, bravo);
    expect(live.body.data.current_question_index).toBe(1);
    expect(live.body.data.my_answers).toEqual([
      expect.objectContaining({ question_id: q0, selected_option: 2 }),
    ]);
    expect((await answer(alpha, b.id, q1, 1)).body.data.points_earned).toBe(
      150
    );
    expect((await answer(bravo, b.id, q1, 1)).status).toBe(200);
    expect((await answer(bravo, b.id, q1, 1)).status).toBe(409); // one answer each

    // Question 2: only Alpha answers. The battle stays live until q2 closes + grace.
    at(b.opensAt, 2 * TIME_LIMIT_S * 1000 + 1_000);
    expect((await answer(alpha, b.id, q2, 1)).status).toBe(200);
    at(b.opensAt, 3 * TIME_LIMIT_S * 1000 + 500);
    live = await call('GET', `/battles/${b.id}/live`, alpha);
    expect(live.body.data.status).toBe('IN_PROGRESS');
    expect(live.body.data.current_question_index).toBe(3);

    // Past the grace: a late answer is refused and the next read finalizes, exactly once.
    at(b.opensAt, 3 * TIME_LIMIT_S * 1000 + 3_000);
    const late = await answer(bravo, b.id, q2, 1);
    expect(late.status).toBe(400);
    expect(late.body.message).toMatch(/after the time limit/);
    hints.length = 0;
    const reads = await Promise.all(
      [alpha, bravo, null, alpha, bravo].map((u) =>
        call('GET', `/battles/${b.id}/live`, u)
      )
    );
    for (const r of reads) {
      expect(r.body.data.status).toBe('COMPLETED');
      expect(r.body.data.winner_id).toBe(alpha);
    }
    expect(hints.map((h) => h.reason)).toEqual(['completed']);
    const ratings = await prisma.userRating.findMany({
      where: { user_id: { in: [alpha, bravo] } },
    });
    expect(ratings.map((r) => r.games_played)).toEqual([1, 1]);
    expect(
      await prisma.battleLeaderboard.count({ where: { battle_id: b.id } })
    ).toBe(2);
    expect((await answer(alpha, b.id, q2, 1)).status).toBe(403); // battle over
    expect(redlockCalls).toHaveLength(0);
  });

  it('completes as soon as every player has answered the last question', async () => {
    const [alpha, bravo] = await makeUsers(2);
    const b = await startedBattle(alpha, bravo, 1);
    at(b.opensAt, 1_000);
    expect((await answer(alpha, b.id, b.questionIds[0], 1)).status).toBe(200);
    hints.length = 0;
    at(b.opensAt, TIME_LIMIT_S * 1000 + 1_000); // closed, but inside the grace
    const rb = await answer(bravo, b.id, b.questionIds[0], 1);
    expect(rb.status).toBe(200);
    expect(rb.body.data.points_earned).toBe(75);
    const row = await prisma.battle.findUniqueOrThrow({ where: { id: b.id } });
    expect(row.status).toBe('COMPLETED');
    expect(hints.filter((h) => h.reason === 'completed')).toHaveLength(1);
    const ratings = await prisma.userRating.findMany({
      where: { user_id: { in: [alpha, bravo] } },
    });
    expect(ratings.map((r) => r.games_played)).toEqual([1, 1]);
  });
});

describe('races Redlock used to guard, now settled by conditional updates', () => {
  it('concurrent joins for the last seats: exactly the seat count gets in', async () => {
    const [creator, ...joiners] = await makeUsers(7);
    const b = await makeBattle(creator, 2);
    const results = await Promise.all(
      joiners.map((u) => call('POST', `/battles/${b.id}/join`, u))
    );
    const ok = results.filter((r) => r.status === 200);
    expect(ok).toHaveLength(2);
    for (const r of results.filter((x) => x.status !== 200)) {
      expect([403, 409]).toContain(r.status);
    }
    const battle = await prisma.battle.findUniqueOrThrow({
      where: { id: b.id },
    });
    expect(battle.current_participants).toBe(2);
    expect(
      await prisma.battleParticipant.count({ where: { battle_id: b.id } })
    ).toBe(2);
    expect(hints.filter((h) => h.reason === 'joined')).toHaveLength(2);
  });

  it('concurrent starts: one wins, the rest get 409, one start hint', async () => {
    const [alpha, bravo] = await makeUsers(2);
    const b = await makeBattle(alpha);
    for (const u of [alpha, bravo])
      await call('POST', `/battles/${b.id}/join`, u);
    await call('POST', `/battles/${b.id}/lobby`, alpha);
    for (const u of [alpha, bravo])
      await call('POST', `/battles/${b.id}/ready`, u);
    hints.length = 0;
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        call('POST', `/battles/${b.id}/start`, alpha)
      )
    );
    expect(results.map((r) => r.status).sort()).toEqual([
      200, 409, 409, 409, 409,
    ]);
    expect(hints.map((h) => h.reason)).toEqual(['started']);
  });

  it('a start whose guard fails rolls its claim back', async () => {
    const [alpha, bravo] = await makeUsers(2);
    const b = await makeBattle(alpha);
    for (const u of [alpha, bravo])
      await call('POST', `/battles/${b.id}/join`, u);
    await call('POST', `/battles/${b.id}/lobby`, alpha);
    await call('POST', `/battles/${b.id}/ready`, alpha); // bravo never readies
    const res = await call('POST', `/battles/${b.id}/start`, alpha);
    expect(res.status).toBe(400);
    const row = await prisma.battle.findUniqueOrThrow({ where: { id: b.id } });
    expect(row.status).toBe('LOBBY');
    expect(row.start_time).toBeNull();
  });

  it('concurrent finalizers: exactly one writes results and Elo', async () => {
    const [alpha, bravo] = await makeUsers(2);
    const b = await startedBattle(alpha, bravo, 1);
    at(b.opensAt, 1_000);
    await answer(alpha, b.id, b.questionIds[0], 1);
    const wins = await Promise.all(
      Array.from({ length: 8 }, () => finalizeBattleServerless(b.id))
    );
    expect(wins.filter(Boolean)).toHaveLength(1);
    const ratings = await prisma.userRating.findMany({
      where: { user_id: { in: [alpha, bravo] } },
    });
    expect(ratings.map((r) => r.games_played)).toEqual([1, 1]);
  });
});
