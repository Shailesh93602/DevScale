import { NextFunction, Request, Response } from 'express';
import { User as SupabaseUser } from '@supabase/supabase-js';
import { createAppError } from '../utils/errorHandler.js';
import logger from '../utils/logger.js';
import prisma from '../lib/prisma.js';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { redis } from '../services/cacheService.js';
import { verifySupabaseToken } from '../utils/verifySupabaseToken.js';
import { hasRole } from '../utils/requestRole.js';

// ─── Token Blocklist ─────────────────────────────────────────────────────────
const TOKEN_BLOCKLIST_PREFIX = 'eduscale:auth:blocklist:';

const isTokenBlocklisted = async (token: string): Promise<boolean> => {
  try {
    const key =
      TOKEN_BLOCKLIST_PREFIX +
      crypto.createHash('sha256').update(token).digest('hex');
    return (await redis.exists(key)) === 1;
  } catch {
    return false;
  }
};

// ─── Redis Auth Cache ───
const AUTH_CACHE_TTL_SECONDS = 5 * 60;
const AUTH_CACHE_PREFIX = 'eduscale:auth:';

const tokenCacheKey = (token: string) =>
  AUTH_CACHE_PREFIX + crypto.createHash('sha256').update(token).digest('hex');

interface AuthCacheData {
  user: SupabaseUser;
  userData: Request['user'];
}

const getAuthCache = async (token: string): Promise<AuthCacheData | null> => {
  try {
    const raw = await redis.get(tokenCacheKey(token));
    return raw ? (JSON.parse(raw) as AuthCacheData) : null;
  } catch {
    return null;
  }
};

/**
 * Seconds the cache entry may live: the normal window, cut to what is left of
 * the token. A cache hit skips verification, so an entry that outlived its
 * token kept an expired token working for up to the full window. A token whose
 * `exp` cannot be read (or has passed) is not cached.
 */
const authCacheTtl = (token: string): number => {
  const exp = (jwt.decode(token) as { exp?: unknown } | null)?.exp;
  if (typeof exp !== 'number') return 0;
  const left = Math.floor(exp - Date.now() / 1000);
  return Math.max(0, Math.min(AUTH_CACHE_TTL_SECONDS, left));
};

const setAuthCache = async (
  token: string,
  user: SupabaseUser,
  userData: Request['user']
) => {
  try {
    const ttl = authCacheTtl(token);
    if (ttl <= 0) return;
    await redis.setex(
      tokenCacheKey(token),
      ttl,
      JSON.stringify({ user, userData })
    );
  } catch {
    // non-fatal
  }
};

export const clearAuthCache = async (token: string) => {
  try {
    await redis.del(tokenCacheKey(token));
  } catch {
    // non-fatal
  }
};

const splitFullName = (fullName?: string) => {
  if (!fullName) return { firstName: '', lastName: '' };
  const parts = fullName.trim().split(/\s+/);
  const firstName = parts[0] || '';
  const lastName = parts.slice(1).join(' ') || '';
  return { firstName, lastName };
};

// Shared with the WebSocket handshake so REST and realtime accept the same
// tokens — see src/utils/verifySupabaseToken.ts.
const verifyToken = (token: string): Promise<SupabaseUser> =>
  verifySupabaseToken(token);

const USERNAME_ATTEMPTS = 3;

const isUniqueViolation = (err: unknown) =>
  (err as { code?: string } | null)?.code === 'P2002';

// Concurrent first requests (REST + socket handshake) both miss and both insert:
// on P2002 return the winner's row, else retry the username suffix (#23-15).
const createSyncedUser = async (
  user: SupabaseUser,
  metadata: Record<string, unknown>
): Promise<Request['user']> => {
  const studentRole = await prisma.role.findUnique({
    where: { name: 'STUDENT' },
  });
  const fullName = metadata.full_name as string;

  for (let attempt = 1; ; attempt++) {
    try {
      const created = (await prisma.user.create({
        data: {
          supabase_id: user.id,
          email: user.email ?? '',
          username:
            (user.email?.split('@')[0] || 'user') +
            '_' +
            crypto.randomBytes(4).toString('hex'),
          first_name:
            (metadata.first_name as string) ||
            splitFullName(fullName).firstName,
          last_name:
            (metadata.last_name as string) || splitFullName(fullName).lastName,
          avatar_url: (metadata.avatar_url as string) || '',
          role_id: studentRole?.id,
          status: 'active',
          is_active: true,
        },
        include: { role: true, subscription: true },
      })) as unknown as Request['user'];
      logger.info('New user synced from Supabase', { userId: created.id });
      return created;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const winner = (await prisma.user.findUnique({
        where: { supabase_id: user.id },
        include: { role: true, subscription: true },
      })) as unknown as Request['user'];
      if (winner) return winner;
      if (attempt >= USERNAME_ATTEMPTS) throw err;
    }
  }
};

/** Find or create our User row for a verified Supabase user. Shared by REST auth and the socket handshake. */
export const syncUser = async (
  user: SupabaseUser
): Promise<Request['user']> => {
  let userData = (await prisma.user.findUnique({
    where: { supabase_id: user.id },
    include: { role: true, subscription: true },
  })) as unknown as Request['user'];

  const metadata = user.user_metadata as Record<string, unknown>;

  if (userData) {
    const needsSync =
      (metadata.first_name && userData.first_name !== metadata.first_name) ||
      (metadata.last_name && userData.last_name !== metadata.last_name) ||
      (metadata.avatar_url && userData.avatar_url !== metadata.avatar_url);

    if (needsSync) {
      userData = (await prisma.user.update({
        where: { id: userData.id },
        data: {
          first_name: (metadata.first_name as string) || userData.first_name,
          last_name: (metadata.last_name as string) || userData.last_name,
          avatar_url: (metadata.avatar_url as string) || userData.avatar_url,
        },
        include: { role: true, subscription: true },
      })) as unknown as Request['user'];
    }
  } else {
    userData = await createSyncedUser(user, metadata);
  }
  return userData;
};

/**
 * An admin suspend (bulkUpdateUsers -> status 'suspended') or is_active=false
 * must actually end access; a valid Supabase JWT alone is not enough. The
 * auth cache holds userData for up to its TTL, so a suspension takes effect
 * within that window.
 */
export const isBarred = (
  u: { status?: string | null; is_active?: boolean } | undefined
) => u?.status === 'suspended' || u?.is_active === false;

// ─── Main Auth Middleware (Required) ──────────────────────────────────────────
export const authMiddleware = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const token = req.headers.authorization?.split(' ')[1];

    if (!token) {
      return next(createAppError('Authorization token required', 401));
    }

    if (await isTokenBlocklisted(token)) {
      return next(createAppError('Token has been revoked', 401));
    }

    const cached = await getAuthCache(token);
    if (cached) {
      if (isBarred(cached.userData)) {
        return next(createAppError('Account suspended', 403));
      }
      req.user = cached.userData;
      req.supabaseUser = cached.user;
      return next();
    }

    const user = await verifyToken(token);
    const userData = await syncUser(user);

    await setAuthCache(token, user, userData);
    if (isBarred(userData)) {
      return next(createAppError('Account suspended', 403));
    }
    req.user = userData;
    req.supabaseUser = user;

    next();
  } catch (err) {
    if (
      err &&
      typeof err === 'object' &&
      'statusCode' in err &&
      err.statusCode === 401
    ) {
      return next(err);
    }
    logger.error('Authentication process failed', { error: err });
    next(createAppError('Authentication failed', 401));
  }
};

export const optionalAuthMiddleware = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return next();
    // A logged-out token is anonymous here too, not the user it used to be.
    if (await isTokenBlocklisted(token)) return next();

    const cached = await getAuthCache(token);
    if (cached) {
      // A suspended account browses public routes as anonymous.
      if (!isBarred(cached.userData)) {
        req.user = cached.userData;
        req.supabaseUser = cached.user;
      }
      return next();
    }

    const user = await verifyToken(token);
    const userData = await syncUser(user);

    if (userData && !isBarred(userData)) {
      await setAuthCache(token, user, userData);
      req.user = userData;
      req.supabaseUser = user;
    }
  } catch {
    // Silent fail for optional auth
  }
  next();
};

export const authorizeRoles = (...allowedRoles: string[]) => {
  // NAMED, not anonymous. Two reasons, both practical:
  //
  //  1. An anonymous middleware shows up as "<anonymous>" in stack traces and
  //     in Express's router stack, which is unhelpful exactly when someone is
  //     working out why a request was rejected.
  //  2. It makes the guard identifiable by inspection, which is what lets
  //     tests/security/adminRouteContract assert that every admin route is
  //     actually gated — rather than trusting that someone remembered.
  return function authorizeRolesMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ) {
    if (!req.user) {
      return next(createAppError('Unauthorized - Login required', 401));
    }
    // Compare case-insensitively: DB role names are uppercase ('ADMIN') but some
    // routes pass lowercase ('admin'). A case-sensitive check silently 403s real
    // admins on those routes (e.g. /analytics/platform, roadmap delete).
    //
    // Routed through the shared `hasRole` reader rather than reaching into
    // `req.user.role` here. Two readers of the same field drifted apart once
    // already — `assertOwnership` compared the relation OBJECT to the string
    // 'ADMIN' and its admin bypass silently never fired. One reader, one rule.
    if (!hasRole(req, ...allowedRoles)) {
      return next(createAppError('Insufficient permissions', 403));
    }
    next();
  };
};
