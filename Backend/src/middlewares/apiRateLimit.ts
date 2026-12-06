import type { NextFunction, Request, RequestHandler, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import { redis } from '../services/cacheService.js';
import { isProduction } from '../config/runtimeMode.js';

// Polled live reads get their own budgets so a battle cannot exhaust the general one.
// Design and sizing: docs/REALTIME_ON_SERVERLESS.md, "Rate limits".
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

export interface RateLimitPolicy {
  /** Every route except the live reads, per IP. */
  general: number;
  /** Live reads, per IP, before auth: the abuse ceiling. */
  liveReadPerIp: number;
  /** Live reads, per signed-in user (per IP when anonymous), after auth. */
  liveReadPerUser: number;
}

export const PRODUCTION_RATE_LIMITS: Readonly<RateLimitPolicy> = {
  general: 100,
  liveReadPerIp: 3000,
  liveReadPerUser: 600,
};

const DEVELOPMENT_RATE_LIMITS: Readonly<RateLimitPolicy> = {
  general: 10000,
  liveReadPerIp: 30000,
  liveReadPerUser: 10000,
};

/** Read per request, so the numbers follow the runtime mode rather than a module-load guess. */
export const rateLimitPolicy = (): Readonly<RateLimitPolicy> =>
  isProduction() ? PRODUCTION_RATE_LIMITS : DEVELOPMENT_RATE_LIMITS;

const LIVE_READ_PATHS = [
  /^\/api\/v1\/battles\/[^/]+\/live\/?$/,
  /^\/api\/v1\/matchmaking\/status\/?$/,
];

/** Exact and case-sensitive: any other spelling stays in the strict general bucket. */
export const isLiveRead = (req: Request): boolean =>
  (req.method === 'GET' || req.method === 'HEAD') &&
  LIVE_READ_PATHS.some((p) => p.test(req.path));

const redisStore = (prefix: string) => {
  const store = new RedisStore({
    prefix,
    sendCommand: (...args: string[]) =>
      redis.call(...(args as [string, ...string[]])) as Promise<RedisReply>,
  });
  // The constructor loads its scripts eagerly; with Redis down that must not be an unhandled rejection.
  store.incrementScriptSha.catch(() => undefined);
  store.getScriptSha.catch(() => undefined);
  return store;
};

const common = {
  windowMs: RATE_LIMIT_WINDOW_MS,
  standardHeaders: true,
  legacyHeaders: false,
};

/** A store failure (Redis down on a cold start) must not 500 every request. */
const failOpen =
  (limiter: RequestHandler): RequestHandler =>
  (req: Request, res: Response, next: NextFunction) => {
    limiter(req, res, (err?: unknown) => {
      if (err) {
        console.warn(
          '[rate-limit] degraded — continuing without throttle:',
          err instanceof Error ? err.message : err
        );
      }
      next();
    });
  };

// `rl:` is the prefix the single global limiter always used, so live counters carry over.
const general = rateLimit({
  ...common,
  limit: () => rateLimitPolicy().general,
  message: 'Too many requests from this IP, please try again later.',
  store: redisStore('rl:'),
});

const liveReadIp = rateLimit({
  ...common,
  limit: () => rateLimitPolicy().liveReadPerIp,
  message: 'Too many requests from this IP, please try again later.',
  store: redisStore('rl-live-ip:'),
});

const liveReadUser = rateLimit({
  ...common,
  limit: () => rateLimitPolicy().liveReadPerUser,
  message: 'Too many live updates requested, please slow down.',
  keyGenerator: (req) =>
    req.user?.id ? `user:${req.user.id}` : `ip:${req.ip}`,
  store: redisStore('rl-live-user:'),
});

/** App-wide, before the routes: live reads hit their per-IP ceiling, everything else `general`. */
export const perIpRateLimit: RequestHandler = failOpen((req, res, next) =>
  (isLiveRead(req) ? liveReadIp : general)(req, res, next)
);

/** On the live-read routes only, after the auth middleware has set `req.user`. */
export const liveReadUserLimiter: RequestHandler = failOpen(liveReadUser);
