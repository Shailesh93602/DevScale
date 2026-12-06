<div align="center">
  <h1>EduScale</h1>
  <p><strong>Engineering learning platform with real-time quiz battles, built to run across several Node.js instances: Socket.io Redis adapter, Redlock, circuit breakers, Prometheus</strong></p>

  <p>
    <a href="https://github.com/Shailesh93602/DevScale/actions/workflows/ci.yml"><img src="https://github.com/Shailesh93602/DevScale/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
    <a href="https://eduscale.vercel.app"><img src="https://img.shields.io/badge/site-eduscale.vercel.app-blue?style=flat-square" alt="Site" /></a>
    <img src="https://img.shields.io/badge/Next.js-16-black?style=flat-square&logo=next.js" alt="Next.js 16" />
    <img src="https://img.shields.io/badge/Socket.io-Redis_Adapter-010101?style=flat-square&logo=socket.io" alt="Socket.io" />
    <img src="https://img.shields.io/badge/Redis-Redlock_%2B_Pub%2FSub-DC382D?style=flat-square&logo=redis" alt="Redis" />
    <img src="https://img.shields.io/badge/Prometheus-prom--client-E6522C?style=flat-square&logo=prometheus" alt="Prometheus" />
  </p>
</div>

---

## What it is

EduScale is an engineering learning platform: roadmaps, articles, coding challenges with AI code review, and real-time multiple-choice quiz battles with Elo matchmaking. The interesting engineering problem is the battles: when two players join a battle room, the server that handles "player 1 joined" and the server that handles "player 2 joined" may be **different Node.js instances**. Without distributed coordination, the battle never starts, or starts twice.

This README covers the infrastructure decisions, not the features.

### Production status

- **Live:** the site ([eduscale.vercel.app](https://eduscale.vercel.app)) and the REST API, both on Vercel. The API's `/api/v1/health` reports Postgres, Redis and the job queue.
- **Not live in production:** real-time battles and matchmaking. Vercel serves no `/socket.io` and runs no battle timers. There are two ways to run them, and neither has been verified end to end in production yet:
  - `REALTIME_TRANSPORT=socketio` (default) needs the long-lived realtime host described in [`Backend/docs/REALTIME_HOSTING.md`](Backend/docs/REALTIME_HOSTING.md), which is not deployed.
  - `REALTIME_TRANSPORT=supabase` runs battles on serverless functions with Postgres state, deadlines instead of timers, and Supabase Realtime broadcast hints. See [`docs/REALTIME_ON_SERVERLESS.md`](docs/REALTIME_ON_SERVERLESS.md). It is off until the backend and frontend env vars are both set.
- Battles work end to end on a local stack (see [Running locally](#running-locally)).

---

## Architecture

```
Browser ──────────────────────────────────────────────────────────────
          WebSocket (wss://)        HTTP (REST/Next.js SSR)
               │                              │
         ┌─────▼──────┐               ┌───────▼───────┐
         │  Socket.io  │               │  Next.js 16   │
         │  Server A   │               │  App Router   │
         └─────┬───────┘               └───────┬───────┘
               │                              │
    @socket.io/redis-adapter          Prisma + PostgreSQL
               │
         ┌─────▼───────────────────────────────┐
         │              Redis                  │
         │  • Pub/Sub (socket.io cross-node)   │
         │  • Redlock (battle locks)           │
         │  • Bull queues (background jobs)    │
         └─────────────────────────────────────┘
               │
         ┌─────▼───────┐
         │  Socket.io  │
         │  Server B   │
         └─────────────┘
```

---

## Key design decisions

### 1. `@socket.io/redis-adapter`: multi-instance Socket.io

The default Socket.io in-memory adapter only broadcasts events within a single Node.js process. With more than one instance, `socket.to(room).emit(...)` would reach only sockets connected to the same instance.

The Redis adapter publishes every room event to a Redis Pub/Sub channel. All instances subscribe and re-emit to their local sockets (`Backend/src/services/socket.ts`):

```ts
import { createAdapter } from '@socket.io/redis-adapter';

this.subClient = this.pubClient.duplicate();
this.io.adapter(createAdapter(this.pubClient, this.subClient));
```

Without this, battles only work when both players hit the same server.

### 2. Redlock: distributed locks on battle transitions

When two players join at the same moment, both instances may detect "room is full" and try to start the battle. Without a lock, both run the start logic and the battle starts twice.

[Redlock](https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/) takes a lock in Redis with a TTL before the critical section. Simplified from `Backend/src/repositories/battle/lock.ts`:

```ts
export async function withBattleLock<T>(battleId, ttlMs, callback, opts = {}) {
  const resource = `battle:lock:${battleId}`;
  // retryCount 0 = fail fast: if the lock is held, another request already won.
  const lock = await redlock.acquire([resource], ttlMs, {
    retryCount: opts.retryCount ?? 0,
  });
  try {
    return await callback(); // only one request reaches here
  } finally {
    await lock.release().catch(() => {}); // ignore "already expired/released"
  }
}
```

**Why fail-fast on start and complete:** if the lock is taken, the other request already won the race. Retrying would queue a second start that runs after the first one finishes. Answer submission, where concurrent requests are legitimate, passes a `retryCount` so it queues instead.

**A lost race and a Redis outage are told apart.** Redlock raises the same error class for both. The lock helper reads the votes against: if every one is a `ResourceLockedError`, the caller gets a 409 ("another action is in progress"); anything else is a 503, so an outage is never reported as contention. Every state transition is also a compare-and-set in Postgres, so the lock is not the only guard.

### 3. opossum: circuit breakers on slow dependencies

Two dependencies can hang a request: the Judge0 code-execution service (coding challenges) and the LLM provider (AI code review, tutor, recommendations).

- **Judge0** (`Backend/src/utils/codeExecutor.ts`): one breaker, 15 s ceiling, opens when at least 50% of calls fail with at least 3 calls in the window, half-opens after 30 s. When it is open, the caller gets a fast 503 ("code execution is temporarily unavailable") instead of waiting. There is no silent fallback result. The axios timeouts underneath are held below the breaker's ceiling by `deadlines.test.ts`, because opossum stops waiting at its deadline but cannot cancel the request it wraps.
- **LLM** (`Backend/src/services/ai/llmService.ts`): one breaker per API key, so a user's own failing key cannot open the breaker for everyone else. Inside it, a multi-model fallback chain with a cooldown survives a single model's 429 or 404.

### 4. prom-client: Prometheus `/metrics`

`Backend/src/services/monitoring/performanceMonitor.ts` exposes:

- `http_request_duration_seconds` histogram (method, matched route pattern, status code)
- `active_connections` gauge
- `memory_usage_bytes` heap gauge
- default Node.js process metrics (CPU, GC, heap, event-loop lag)

The route label is the matched route pattern (`/:id`), not the raw path, to keep cardinality bounded. In production, `/metrics` answers only with a `METRICS_TOKEN` bearer token and returns 404 when no token is configured, so latency data and the route table are not public.

### 5. Bull queues: background jobs

Transactional email (with a dead-letter queue) and the scheduled audit-log retention job run on Redis-backed Bull queues, outside request handlers (`Backend/src/utils/emailService.ts`, `Backend/src/services/auditRetentionJob.ts`).

---

## Running locally

### Prerequisites

- Node.js 20+ (CI runs 20)
- PostgreSQL with the **pgvector** extension. The simplest route is the image CI uses: `docker run -d -p 5432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=eduscale pgvector/pgvector:pg16`
- Redis (local, or Upstash free tier)
- A Supabase project (auth)

### 1. Clone

```bash
git clone https://github.com/Shailesh93602/DevScale.git eduscale
cd eduscale
```

### 2. Backend (Express + Prisma, port 5000)

```bash
cd Backend
npm install
cp .env.example .env        # fill in the required values below
npx prisma migrate deploy   # applies the committed migrations
npm run seed:all            # roles, features, permissions
npm run dev                 # http://localhost:5000
```

On macOS, AirPlay Receiver may already hold port 5000. Set `PORT` in `Backend/.env` and point the frontend URLs at it.

### 3. Frontend (Next.js, port 3000)

```bash
cd Frontend
npm install
cp .env.example .env        # fill in the values below
npm run dev                 # http://localhost:3000
```

### 4. Tests

```bash
# Backend: Jest. Needs a LOCAL Postgres; the suite refuses any database that is
# not local and named *_test or *_e2e (see src/tests/helpers/assertTestDatabase.ts).
cd Backend && npm test

# Frontend: Vitest unit tests, then the WCAG 2.1 AA sweep CI runs on public routes
cd Frontend && npm run test:unit
npx playwright test tests/accessibility.spec.ts --no-deps -g "Public"
```

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs lint, format, type-check, backend tests against a pgvector Postgres service, builds, dependency audits and the accessibility sweep on every push and pull request to `main`.

---

## Environment variables

The full, commented lists are in `Backend/.env.example` and `Frontend/.env.example`. The backend validates its environment at start-up (`Backend/src/config/env.ts`) and exits with a list of what is missing.

### Backend (`Backend/.env`)

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `DIRECT_URL` | Yes | Direct (non-pooled) PostgreSQL URL, used by migrations |
| `SUPABASE_URL` | Yes | Supabase project URL |
| `SUPABASE_PUBLISHABLE_KEY` | Yes | Supabase publishable key |
| `REDIS_URL` | Yes | Used by the socket adapter, Redlock and Bull |
| `CORS_ORIGIN` | Yes | Comma-separated allowed origins, e.g. `http://localhost:3000` |
| `PORT` | No | API port (default 5000) |
| `GEMINI_API_KEY` | No | AI code review, tutor and recommendations are off without it |
| `SECRET_ENCRYPTION_KEY` | No | Needed only to store a user's own LLM API key ([`docs/BYO-API-KEYS.md`](docs/BYO-API-KEYS.md)) |
| `REALTIME_TRANSPORT` | No | `socketio` (default) or `supabase` |
| `CLOUDINARY_*` | No | Media uploads |

### Frontend (`Frontend/.env`)

| Variable | Required | Description |
|---|---|---|
| `NEXT_PUBLIC_API_BASE_URL` | Yes | Backend REST URL, e.g. `http://localhost:5000/api/v1` |
| `NEXT_PUBLIC_WS_URL` | Yes | Socket.io server URL, e.g. `http://localhost:5000` |
| `NEXT_PUBLIC_SUPABASE_URL` | Yes | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Yes | Supabase publishable key |
| `NEXT_PUBLIC_REALTIME_TRANSPORT` | No | Must match the backend's `REALTIME_TRANSPORT` |

---

## Tech stack

| Layer | Package | Why |
|---|---|---|
| Real-time transport | `socket.io` | WebSocket with fallback, room model |
| Multi-instance scaling | `@socket.io/redis-adapter` | Cross-node Pub/Sub for Socket.io rooms |
| Distributed locking | `redlock` | Serializes battle start, answers and completion |
| Circuit breakers | `opossum` | Fast failure when Judge0 or the LLM provider degrades |
| LLM + retrieval | Gemini, `pgvector` | AI code review, tutor, recommendations ([`docs/AI-RECOMMENDATIONS.md`](docs/AI-RECOMMENDATIONS.md)) |
| Metrics | `prom-client` | Prometheus `/metrics`, token-gated in production |
| Background jobs | `bull` | Email delivery with a DLQ, audit-log retention |
| ORM | `prisma` | Type-safe PostgreSQL queries and migrations |
| Frontend | `next.js 16` | App Router, SSR, Server Components |
| State | `redux-toolkit` | Battle state, user session |

More: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · [`FINDINGS.md`](FINDINGS.md) (defects found in this codebase and how each was fixed) · [`docs/SECURITY.md`](docs/SECURITY.md).

---

Built by [Shailesh Chaudhari](https://shaileshchaudhari.vercel.app)
