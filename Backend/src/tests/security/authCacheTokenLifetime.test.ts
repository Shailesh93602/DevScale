// The auth cache must never outlive the token it was built from, and optional
// auth must refuse a revoked token the same way required auth does.
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';

const mockRedis = {
  setex: jest.fn().mockResolvedValue('OK' as never),
  del: jest.fn().mockResolvedValue(1 as never),
  get: jest.fn().mockResolvedValue(null as never),
  exists: jest.fn().mockResolvedValue(0 as never),
};
jest.mock('../../services/cacheService', () => ({ redis: mockRedis }));

const DB_USER = {
  id: 'db-user-1',
  supabase_id: 'sb-1',
  email: 'u@example.com',
  first_name: 'A',
  last_name: 'B',
  avatar_url: '',
  role: { name: 'STUDENT' },
  subscription: null,
};
jest.mock('../../lib/prisma', () => ({
  __esModule: true,
  default: {
    user: { findUnique: jest.fn().mockResolvedValue(DB_USER as never) },
    role: { findUnique: jest.fn() },
  },
}));
jest.mock('../../utils/logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../utils/verifySupabaseToken', () => ({
  verifySupabaseToken: jest.fn().mockResolvedValue({
    id: 'sb-1',
    email: 'u@example.com',
    user_metadata: {},
  } as never),
}));

import {
  authMiddleware,
  optionalAuthMiddleware,
} from '../../middlewares/authMiddleware';

const AUTH_CACHE_TTL_SECONDS = 5 * 60;
const tokenExpiringIn = (seconds: number) =>
  jwt.sign(
    { sub: 'sb-1', exp: Math.floor(Date.now() / 1000) + seconds },
    'test-only-secret'
  );

const reqWith = (token: string) =>
  ({ headers: { authorization: `Bearer ${token}` } }) as unknown as Request;
const res = {} as Response;

const authCacheTtl = (): number | undefined => {
  const call = mockRedis.setex.mock.calls.find((c) =>
    String(c[0]).startsWith('eduscale:auth:')
  );
  return call ? Number(call[1]) : undefined;
};

describe('auth cache lifetime', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRedis.get.mockResolvedValue(null as never);
    mockRedis.exists.mockResolvedValue(0 as never);
  });

  it('a token with 60 s left is cached for at most 60 s', async () => {
    const next = jest.fn();
    await authMiddleware(
      reqWith(tokenExpiringIn(60)),
      res,
      next as NextFunction
    );
    expect(next).toHaveBeenCalledWith();
    const ttl = authCacheTtl();
    expect(ttl).toBeDefined();
    expect(ttl!).toBeGreaterThan(0);
    expect(ttl!).toBeLessThanOrEqual(60);
  });

  it('a token with hours left is cached for the normal window', async () => {
    await authMiddleware(
      reqWith(tokenExpiringIn(3600)),
      res,
      jest.fn() as NextFunction
    );
    expect(authCacheTtl()).toBe(AUTH_CACHE_TTL_SECONDS);
  });

  it('a token already past its exp is not cached at all', async () => {
    // The verifier accepted it (clock skew, or the HTTP fallback), but a cache
    // entry would keep it working for the whole cache window.
    await authMiddleware(
      reqWith(tokenExpiringIn(-5)),
      res,
      jest.fn() as NextFunction
    );
    expect(authCacheTtl()).toBeUndefined();
  });

  it('a token with no readable exp is not cached', async () => {
    await authMiddleware(reqWith('not-a-jwt'), res, jest.fn() as NextFunction);
    expect(authCacheTtl()).toBeUndefined();
  });

  it('optional auth caps its cache entry the same way', async () => {
    await optionalAuthMiddleware(
      reqWith(tokenExpiringIn(60)),
      res,
      jest.fn() as NextFunction
    );
    const ttl = authCacheTtl();
    expect(ttl).toBeDefined();
    expect(ttl!).toBeLessThanOrEqual(60);
  });
});

describe('optionalAuthMiddleware and the logout blocklist', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRedis.exists.mockResolvedValue(1 as never); // blocklisted
    mockRedis.get.mockResolvedValue(
      JSON.stringify({ user: { id: 'sb-1' }, userData: DB_USER }) as never
    );
  });

  it('a revoked token is anonymous, even with a warm auth cache', async () => {
    const req = reqWith(tokenExpiringIn(3600));
    const next = jest.fn();
    await optionalAuthMiddleware(req, res, next as NextFunction);
    expect(next).toHaveBeenCalledWith();
    expect(req.user).toBeUndefined();
  });
});
