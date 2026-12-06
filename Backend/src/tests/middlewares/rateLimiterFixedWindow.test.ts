// createRateLimiter promises "max requests per window". The window must start at
// the first request and end windowMs later; a request inside it must not push
// the end back, or a client that keeps calling is never given a fresh window.
//
// CI has no Redis, so ioredis is replaced by an in-memory fake on a manual
// clock that follows Redis semantics: INCR keeps a key's TTL, EXPIRE/PEXPIRE
// overwrite it, SET … NX only writes an absent key.
import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

type Entry = { value: string; expiresAt: number | null };

const clock = { now: 0 };
const store = new Map<string, Entry>();

function live(key: string): Entry | undefined {
  const entry = store.get(key);
  if (entry && entry.expiresAt !== null && entry.expiresAt <= clock.now) {
    store.delete(key);
    return undefined;
  }
  return entry;
}

const commands: Record<string, (...args: unknown[]) => unknown> = {
  incr(key) {
    const k = String(key);
    const entry = live(k);
    const next = Number(entry?.value ?? 0) + 1;
    store.set(k, { value: String(next), expiresAt: entry?.expiresAt ?? null });
    return next;
  },
  expire(key, seconds) {
    const entry = live(String(key));
    if (!entry) return 0;
    entry.expiresAt = clock.now + Number(seconds) * 1000;
    return 1;
  },
  pexpire(key, ms) {
    const entry = live(String(key));
    if (!entry) return 0;
    entry.expiresAt = clock.now + Number(ms);
    return 1;
  },
  pttl(key) {
    const entry = live(String(key));
    if (!entry) return -2;
    return entry.expiresAt === null ? -1 : entry.expiresAt - clock.now;
  },
  set(key, value, ...opts) {
    const k = String(key);
    const flags = opts.map((o) => String(o).toUpperCase());
    if (flags.includes('NX') && live(k)) return null;
    let expiresAt: number | null = null;
    const px = flags.indexOf('PX');
    const ex = flags.indexOf('EX');
    if (px >= 0) expiresAt = clock.now + Number(opts[px + 1]);
    if (ex >= 0) expiresAt = clock.now + Number(opts[ex + 1]) * 1000;
    store.set(k, { value: String(value), expiresAt });
    return 'OK';
  },
};

class FakeRedis {
  on() {
    return this;
  }
  disconnect() {}
  multi() {
    const queued: Array<[string, unknown[]]> = [];
    const chain: Record<string, unknown> = {
      exec: async () =>
        queued.map(([name, args]) => [null, commands[name](...args)]),
    };
    for (const name of Object.keys(commands)) {
      chain[name] = (...args: unknown[]) => {
        queued.push([name, args]);
        return chain;
      };
    }
    return chain;
  }
}

function call(limiter: RequestHandler): Promise<number> {
  return new Promise((resolve) => {
    let status = 200;
    const res = {
      setHeader: () => res,
      status: (code: number) => {
        status = code;
        return res;
      },
      json: () => resolve(status),
    } as unknown as Response;
    const req = { ip: '203.0.113.7', method: 'POST', path: '/x' } as Request;
    limiter(req, res, (() => resolve(200)) as NextFunction);
  });
}

function loadLimiter(windowMs: number, max: number): RequestHandler {
  let limiter!: RequestHandler;
  jest.isolateModules(() => {
    jest.doMock('ioredis', () => ({ Redis: FakeRedis }));
    const mod = jest.requireActual<
      typeof import('../../middlewares/rateLimiter')
    >('../../middlewares/rateLimiter');
    limiter = mod.createRateLimiter({ windowMs, max, keyPrefix: 'fw-test' });
  });
  return limiter;
}

describe('createRateLimiter is a fixed window', () => {
  beforeEach(() => {
    store.clear();
    clock.now = 0;
  });

  it('allows max requests in a window and refuses the next', async () => {
    const limiter = loadLimiter(10_000, 2);
    expect(await call(limiter)).toBe(200);
    expect(await call(limiter)).toBe(200);
    expect(await call(limiter)).toBe(429);
  });

  it('opens a fresh window windowMs after the first request, however often the client called', async () => {
    const limiter = loadLimiter(10_000, 2);
    clock.now = 0;
    expect(await call(limiter)).toBe(200);
    clock.now = 4_000;
    expect(await call(limiter)).toBe(200);
    clock.now = 8_000;
    expect(await call(limiter)).toBe(429);
    clock.now = 10_500;
    expect(await call(limiter)).toBe(200);
  });

  it('a refused client that keeps polling is admitted once its window ends', async () => {
    const limiter = loadLimiter(10_000, 1);
    const admittedAt: number[] = [];
    for (let t = 0; t <= 30_000; t += 3_000) {
      clock.now = t;
      if ((await call(limiter)) === 200) admittedAt.push(t);
    }
    // Windows [0,10s), [12s,22s), [24s,34s): one admission each.
    expect(admittedAt).toEqual([0, 12_000, 24_000]);
  });

  it('keeps a sub-second window instead of expiring the counter at once', async () => {
    const limiter = loadLimiter(500, 1);
    expect(await call(limiter)).toBe(200);
    clock.now = 100;
    expect(await call(limiter)).toBe(429);
    clock.now = 600;
    expect(await call(limiter)).toBe(200);
  });
});
