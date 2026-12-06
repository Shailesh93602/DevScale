// Production rate limits through the real limiter and the real battle + matchmaking routers.
// Controllers are stubbed: only which bucket a request lands in, and when it is refused, matter.
import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

jest.mock('rate-limit-redis', () => {
  const { MemoryStore } =
    jest.requireActual<typeof import('express-rate-limit')>(
      'express-rate-limit'
    );
  class RedisStore extends MemoryStore {
    incrementScriptSha = Promise.resolve('sha');
    getScriptSha = Promise.resolve('sha');
  }
  return { RedisStore };
});

jest.mock('../../services/cacheService.js', () => ({
  redis: { call: async () => 'OK' },
}));

const pass = (_req: Request, _res: Response, next: NextFunction) => next();
jest.mock('../../middlewares/battleRateLimiter', () => ({
  battleCreationLimiter: pass,
  battleJoinLimiter: pass,
  battleSubmissionLimiter: pass,
}));
jest.mock('../../middlewares/battleAntiCheatMiddleware', () => ({
  battleAntiCheatMiddleware: pass,
}));
jest.mock('../../middlewares/battleParticipantMiddleware', () => ({
  battleParticipantMiddleware: pass,
}));
jest.mock('../../middlewares/validateRequest', () => ({
  validateRequest: () => pass,
}));

// x-test-user signs the request in; `authMiddleware` refuses a request without it, as a bad token would.
jest.mock('../../middlewares/authMiddleware', () => {
  const asUser = (req: Request) => {
    const id = req.headers['x-test-user'];
    if (typeof id === 'string') {
      (req as unknown as { user: unknown }).user = { id, username: id };
    }
    return typeof id === 'string';
  };
  return {
    authMiddleware: (req: Request, res: Response, next: NextFunction) =>
      asUser(req) ? next() : res.status(401).json({ message: 'no token' }),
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

const ok = (_req: Request, res: Response) => res.status(200).json({ ok: true });
const stubController = () =>
  class {
    constructor() {
      return new Proxy({}, { get: () => ok });
    }
  };
jest.mock('../../controllers/battleControllers', () => ({
  __esModule: true,
  default: stubController(),
}));
jest.mock('../../controllers/matchmakingController.js', () => ({
  __esModule: true,
  default: stubController(),
}));

import express from 'express';
import battleRouter from '../../routes/battleRoutes';
import { MatchmakingRoutes } from '../../routes/matchmakingRoutes';
import {
  PRODUCTION_RATE_LIMITS,
  isLiveRead,
  perIpRateLimit,
} from '../../middlewares/apiRateLimit';

const app = express();
app.set('trust proxy', 1); // as main.ts
app.use(perIpRateLimit);
app.use('/api/v1/battles', battleRouter);
app.use('/api/v1/matchmaking', new MatchmakingRoutes().getRouter());

let server: Server;
let base = '';
let savedVercelEnv: string | undefined;

beforeAll(async () => {
  savedVercelEnv = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = 'production';
  server = app.listen(0);
  server.keepAliveTimeout = 120_000;
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  if (savedVercelEnv === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = savedVercelEnv;
  await new Promise((r) => server.close(r));
});

jest.setTimeout(60_000);

let ipSeq = 0;
const freshIp = () => `203.0.113.${++ipSeq}`;

async function hit(
  ip: string,
  method: string,
  route: string,
  user?: string
): Promise<number> {
  const headers: Record<string, string> = { 'X-Forwarded-For': ip };
  if (user) headers['x-test-user'] = user;
  const res = await fetch(`${base}/api/v1${route}`, { method, headers });
  await res.arrayBuffer();
  return res.status;
}

async function many(n: number, call: () => Promise<number>): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < n; i += 50) {
    const batch = Math.min(50, n - i);
    out.push(...(await Promise.all(Array.from({ length: batch }, call))));
  }
  return out;
}

const BATTLE = '11111111-1111-4111-8111-111111111111';

/** One player's 15 minutes: three 60 s matchmaking waits polled every 3 s, then two
 *  5-question battles on the 5 s fallback poll, with page loads and every write. */
async function playerSession(ip: string, user: string): Promise<number[]> {
  const statuses: number[] = [];
  const s = async (method: string, route: string) =>
    statuses.push(await hit(ip, method, route, user));
  for (let wait = 0; wait < 3; wait++) {
    await s('POST', '/matchmaking/join');
    for (let i = 0; i < 20; i++) await s('GET', '/matchmaking/status');
    if (wait < 2) await s('POST', '/matchmaking/leave');
  }
  for (let battle = 0; battle < 2; battle++) {
    await s('GET', `/battles/${BATTLE}`);
    await s('GET', `/battles/${BATTLE}/leaderboard`);
    await s('GET', `/battles/${BATTLE}/questions`);
    await s('POST', `/battles/${BATTLE}/join`);
    await s('POST', `/battles/${BATTLE}/ready`);
    // 36 fallback polls + 7 deadline reads + ~22 hint reads.
    for (let i = 0; i < 65; i++) await s('GET', `/battles/${BATTLE}/live`);
    for (let q = 0; q < 5; q++) await s('POST', '/battles/answer');
    await s('GET', `/battles/${BATTLE}/my-results`);
  }
  return statuses;
}

describe('live reads have their own budget (production limits)', () => {
  it('two players behind one IP play matchmaking and two full battles in one window without a 429', async () => {
    const ip = freshIp();
    const [a, b] = await Promise.all([
      playerSession(ip, 'player-a'),
      playerSession(ip, 'player-b'),
    ]);
    // More requests than the old single 100-per-IP budget allowed.
    expect(a.length + b.length).toBeGreaterThan(
      4 * PRODUCTION_RATE_LIMITS.general
    );
    expect([...a, ...b].filter((s) => s === 429)).toEqual([]);
  });

  it('one user polling past the per-user budget gets 429; another user on the same IP does not', async () => {
    const ip = freshIp();
    const max = PRODUCTION_RATE_LIMITS.liveReadPerUser;
    const statuses = await many(max, () =>
      hit(ip, 'GET', `/battles/${BATTLE}/live`, 'greedy')
    );
    expect(statuses.every((s) => s === 200)).toBe(true);
    expect(await hit(ip, 'GET', `/battles/${BATTLE}/live`, 'greedy')).toBe(429);
    expect(await hit(ip, 'GET', '/matchmaking/status', 'greedy')).toBe(429);
    expect(await hit(ip, 'GET', '/matchmaking/status', 'neighbour')).toBe(200);
  });

  it('anonymous live reads are budgeted per IP', async () => {
    const ip = freshIp();
    const max = PRODUCTION_RATE_LIMITS.liveReadPerUser;
    await many(max, () => hit(ip, 'GET', `/battles/${BATTLE}/live`));
    expect(await hit(ip, 'GET', `/battles/${BATTLE}/live`)).toBe(429);
    expect(await hit(freshIp(), 'GET', `/battles/${BATTLE}/live`)).toBe(200);
  });

  it('a flood of unauthenticated status polls is capped per IP before auth runs', async () => {
    const ip = freshIp();
    const max = PRODUCTION_RATE_LIMITS.liveReadPerIp;
    const statuses = await many(max, () =>
      hit(ip, 'GET', '/matchmaking/status')
    );
    expect(statuses.every((s) => s === 401)).toBe(true);
    expect(await hit(ip, 'GET', '/matchmaking/status')).toBe(429);
    expect(await hit(ip, 'GET', '/matchmaking/status', 'real-user')).toBe(429);
  });

  it('writes and every other route keep the strict per-IP budget, which live reads do not spend', async () => {
    const ip = freshIp();
    const max = PRODUCTION_RATE_LIMITS.general;
    await many(50, () => hit(ip, 'GET', `/battles/${BATTLE}/live`, 'w'));
    const writes = await many(max, () =>
      hit(ip, 'POST', `/battles/${BATTLE}/ready`, 'w')
    );
    expect(writes.every((s) => s === 200)).toBe(true);
    expect(await hit(ip, 'POST', '/battles/answer', 'w')).toBe(429);
    expect(await hit(ip, 'GET', `/battles/${BATTLE}`, 'w')).toBe(429);
    expect(await hit(ip, 'POST', '/matchmaking/join', 'w')).toBe(429);
    expect(await hit(ip, 'GET', `/battles/${BATTLE}/live`, 'w')).toBe(200);
  });
});

describe('isLiveRead', () => {
  const req = (method: string, p: string) => ({ method, path: p }) as Request;
  it('matches only GET/HEAD on the two exact live-read paths', () => {
    expect(isLiveRead(req('GET', `/api/v1/battles/${BATTLE}/live`))).toBe(true);
    expect(isLiveRead(req('HEAD', '/api/v1/matchmaking/status'))).toBe(true);
    expect(isLiveRead(req('POST', `/api/v1/battles/${BATTLE}/live`))).toBe(
      false
    );
    expect(isLiveRead(req('GET', '/api/v1/battles/a/b/live'))).toBe(false);
    expect(isLiveRead(req('GET', '/API/V1/MATCHMAKING/STATUS'))).toBe(false);
    expect(isLiveRead(req('GET', '/api/v1/matchmaking/status/x'))).toBe(false);
  });
});

describe('wiring', () => {
  it('main.ts installs this limiter app-wide', () => {
    const main = fs.readFileSync(
      path.join(__dirname, '..', '..', 'main.ts'),
      'utf8'
    );
    expect(main).toMatch(/this\.app\.use\(perIpRateLimit\);/);
  });
});
