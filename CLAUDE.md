# EduScale — Production Scaling Log

A scaling and production-readiness log for a solo-built platform: what was changed, when, and
why. Every number in this file is one the code or its tests produce today — there are no
targets in it. *(The opener used to name a user-count target that nothing in the repo measured;
removed 2026-09-05. `Frontend/src/lib/no-scale-claims.test.ts` fails if a figure like that
reappears here, in the README, FINDINGS, `docs/`, or `llms.txt`.)*

---

## Architecture

- **Backend:** Express.js + TypeScript, port 5000 (dev) — two entry points: `main.ts` (App class, primary) and `server.ts` + `app.logic.ts` (legacy routes)
- **Frontend:** Next.js 16 (App Router), deployed on Vercel
- **DB:** PostgreSQL via Supabase + Prisma ORM (48+ models)
- **Cache/Queue:** Redis via ioredis, Bull for background jobs
- **WebSocket:** Socket.io with `@socket.io/redis-adapter` (multi-server safe as of 2026-03-26)
- **Auth:** Supabase JWT — verified locally via `SUPABASE_JWT_SIGNING_KEY`; blocklist in Redis
- **CI/CD:** GitHub Actions (lint/typecheck/tests/build); both halves DEPLOY TO VERCEL
  (`eduscale.vercel.app` + `api-eduscale.vercel.app`). *(This line used to say "AWS ECR → ECS" —
  aspirational, never true: no Dockerfile or docker step exists anywhere in this repo, and the
  backend's health endpoint answers from Vercel. Corrected 2026-08-29.)*

## Required Env Vars

```
DATABASE_URL, DIRECT_URL         # PostgreSQL (Supabase)
REDIS_URL                        # Redis instance
SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY  # Supabase project
SUPABASE_JWT_SIGNING_KEY              # Local JWT verification
SENTRY_DSN                       # Error tracking (backend)
NEXT_PUBLIC_SENTRY_DSN           # Error tracking (frontend) — NOT YET SET
CLOUDINARY_*                     # Media CDN
CORS_ORIGIN                      # Comma-separated production origins
PORT                             # Default 5000
API_URL                          # Must be https:// in production
```

---

## Session Log

### 2026-03-26 — Session 1 (commit `e2dd897`)

| Item | Files | Status |
|------|-------|--------|
| Redis-backed rate limiter | `src/main.ts` | ✅ Done |
| Deep health check (`/api/v1/health`) | `src/routes/healthCheckRoutes.ts` | ✅ Done |
| `unhandledRejection` + `uncaughtException` process handlers | `src/main.ts`, `src/app.logic.ts` | ✅ Done |
| authCache Map → Redis SETEX (SHA-256 keyed) | `src/middlewares/authMiddleware.ts` | ✅ Done |
| Socket.io Redis adapter + Redis Sets for socket/battle state | `src/services/socket.ts`, `package.json` | ✅ Done |
| Redis connection `console.error` → Winston logger | `src/services/redis.ts` | ✅ Done |

---

### 2026-03-27 — Session 2 (commits `52876a1` → `aa2af6f`)

| Item | Files | Status |
|------|-------|--------|
| Winston logger restored — JSON in prod, colorized in dev, AsyncLocalStorage requestId | `src/utils/logger.ts` | ✅ Done |
| requestId middleware — UUID per request, echoed in response header | `src/middlewares/requestIdMiddleware.ts` | ✅ Done |
| Sentry wired — `src/instrument.ts` imported before all other code | `src/instrument.ts`, `src/main.ts`, `src/app.logic.ts` | ✅ Done |
| All `console.*` replaced with structured logger calls | 6 files across controllers/middlewares/services | ✅ Done |
| JWT blocklist — `POST /api/v1/auth/logout` + authMiddleware blocklist check | `src/controllers/authController.ts`, `src/routes/authRoutes.ts`, `src/middlewares/authMiddleware.ts` | ✅ Done |
| Auth rate limiter wired to logout endpoint | `src/routes/authRoutes.ts` | ✅ Done |
| Hardcoded `http://` URL in swagger.ts fixed | `src/config/swagger.ts` | ✅ Done |
| `sanitize-html` utility — `sanitizeText` + `sanitizeRichText` | `src/utils/sanitize.ts` | ✅ Done |
| HTML sanitization wired into article + forum controllers | `src/controllers/articleController.ts`, `src/controllers/communityForumControllers.ts` | ✅ Done |
| `req.requestId` added to Express type declaration | `src/types/express/index.d.ts` | ✅ Done |

---

### 2026-03-27 — Session 3 (commits `a8cca110` → `3ea47e89`)

| Item | Files | Status |
|------|-------|--------|
| DB composite indexes — Battle, Enrollment, ForumPost, ForumComment, LeaderboardEntry | `prisma/schema.prisma` | ✅ Done |
| requestId in error handler response body | `src/middlewares/errorHandler.ts` | ✅ Done |
| Helmet CSP tightened — explicit script-src, connect-src, img-src, frame-ancestors | `src/main.ts` | ✅ Done |
| PM2 cluster mode — `ecosystem.config.js`, npm scripts, 512MB restart threshold | `ecosystem.config.js`, `package.json` | ✅ Done |
| Cache-Aside for Leaderboard (Redis, TTL 60s) + `invalidateLeaderboard()` | `src/repositories/leaderboardRepository.ts` | ✅ Done |
| Cache-Aside for Roadmaps — migrated from in-memory to Redis (TTL 24h public, 5m auth) | `src/repositories/roadmapRepository.ts` | ✅ Done |
| RBAC audit — `authorizeRoles('ADMIN')` added to rbacRoutes, articleRoutes, communityForumRoutes | `src/routes/rbacRoutes.ts`, `articleRoutes.ts`, `communityForumRoutes.ts` | ✅ Done |

---

### 2026-09-05 — Build identity on both halves

| Item | Files | Status |
|------|-------|--------|
| `GET /api/v1/health` JSON now carries `version: { sha, shortSha, ref, env }` (+ `X-App-Commit` header) from Vercel's system env, `unknown` when unset; the postgres/redis/queue checks and `/ready` are unchanged. Exists so a checker can compare LIVE against `main` — a deploy that stops updating still answers 200 | `Backend/src/utils/appVersion.ts`, `Backend/src/routes/healthCheckRoutes.ts`, `Backend/src/tests/routes/healthCheckRoutes.test.ts` | ✅ Done |
| Frontend `GET /api/version` — public, no DB, `force-dynamic`, `no-store` + `noindex`: `{ sha, shortSha, ref, deployedAt, env }`; git fields from runtime env else baked at build by `next.config.mjs` `env`, `deployedAt` = build time only | `Frontend/src/lib/app-version.ts`, `Frontend/src/app/api/version/route.ts` (+ `route.test.ts`), `Frontend/next.config.mjs` | ✅ Done |

### 2026-09-05 — Embedding fingerprint: a model change now invalidates every vector

| Item | Files | Status |
|------|-------|--------|
| The ingest skip compared the content hash only, so changing `GEMINI_EMBEDDING_MODEL` and reindexing re-embedded nothing — unchanged texts kept the old model's vectors next to new content's, one pgvector table holding two incomparable spaces, and `reindexAll` reported `skipped` for all of it. The skip now compares (content hash, model, dimensions); `dimensions` is a new additive column (`INTEGER NOT NULL DEFAULT 768`, verified on local pg17). `reindexAll({ force })` / `POST …/admin/reindex-challenges?force=true` bypasses the fingerprint. Docs: `docs/AI-RECOMMENDATIONS.md` | `Backend/src/services/ai/contentIngestService.ts`, `Backend/src/repositories/contentEmbeddingRepository.ts`, `Backend/src/services/ai/challengeIngestService.ts`, `Backend/src/controllers/recommendationController.ts`, `Backend/prisma/migrations/20260905120000_content_embedding_dimensions/`, tests under `Backend/src/tests/{ai,services,controllers}/` | ✅ Done |

### 2026-09-06 — Migration idempotency: audited against production, guarded going forward

| Item | Files | Status |
|------|-------|--------|
| `prisma migrate deploy` runs on every production deploy, so one migration that hits an object the database already has is recorded failed and **every later deploy** dies on `P3009` before compiling — the outage that cost the sibling repo seven days. Audited read-only against production: exactly the 15 repo migrations, none unfinished or rolled back, all 15 checksums matching the files, and a pg17 replay of the chain produced an object set identical to production's `public` schema (356 indexes / 126 tables / 1001 columns / 285 constraints, empty diff both directions). **EduScale is not at risk today.** Two migrations were nonetheless `resolve --applied` with zero steps, so DDL does reach this database out of band. New guard test: index/table/extension/column need `IF NOT EXISTS`; type/constraint need `DROP … IF EXISTS` or a `DO $$ … duplicate_object` block; `CONCURRENTLY` exempt. The 11 applied migrations are ratcheted by offender count, and every migration's sha256 is pinned to the checksum production recorded (`P3006` guard). No migration SQL was edited — production has applied all 15. Recovery procedure, rehearsed end to end on a scratch database: `docs/MIGRATIONS.md`; write-up: `FINDINGS.md` #12 | `Backend/src/tests/migrations/migrationIdempotency.test.ts`, `docs/MIGRATIONS.md`, `FINDINGS.md` | ✅ Done |

### 2026-09-06 — Slow dependencies: every recovery path needed a rejection to arrive

| Item | Files | Status |
|------|-------|--------|
| Three circuit breakers, fail-open cache reads and a swallow-wrapped rate limiter all fire on a **rejection**; none fires when a dependency is slow. `opossum`'s `timeout` frees the caller without cancelling the request (no `AbortSignal` is threaded into anything it wraps), and `maxRetriesPerRequest: null` with no `commandTimeout` meant a slow-but-connected Redis produced awaits that never settled — making `getCache`, `getAuthCache`, `isTokenBlocklisted` and the rate limiter's swallow-wrapper unreachable in the one case they exist for (measured: `STILL PENDING` vs `rejected in 2001ms`). New rule, asserted as inequalities so a breaker cannot be moved without failing a test: **a call inside a breaker gets a transport timeout at or below the breaker's.** Bounded: the cache client (`commandTimeout`), `supabase.auth.getUser` (was unbounded and reached precisely when JWKS was slow), Judge0 submit/poll, Gemini generate, the embedding call (the only Gemini path with no breaker), and SMTP (holds a Bull worker slot). JWKS was **dismissed as already bounded** — `jose` defaults `timeoutDuration` to 5000 ms — but its key set was being rebuilt per call, discarding a 10-minute cache; now hoisted. Written up rather than half-fixed: the shared `judge0Breaker` behind an unbounded per-user `Promise.all`, `getWithLock`'s unbounded recursion, `transactionManager`'s race-without-rollback, and the frontend's edge-middleware `getUser` — `docs/SLOW-DEPENDENCIES.md`, `FINDINGS.md` #13 | `Backend/src/utils/deadlines.ts` (new), `Backend/src/services/cacheService.ts`, `Backend/src/utils/verifySupabaseToken.ts`, `Backend/src/utils/codeExecutor.ts`, `Backend/src/services/ai/llmConfig.ts`, `Backend/src/services/ai/embeddingProvider.ts`, `Backend/src/utils/emailService.ts`, `Backend/src/tests/services/slowDependency.test.ts` (new), `docs/SLOW-DEPENDENCIES.md` (new), `FINDINGS.md` | ✅ Done |

### 2026-09-06 — Runtime mode: production is the union of the signals, not `NODE_ENV` alone

| Item | Files | Status |
|------|-------|--------|
| The same commit (`953fab9`) was serving on two production hosts and only one was hardened. `api.eduscale.exaveltech.com` has a `NODE_ENV` that is not `production`, and all thirteen `process.env.NODE_ENV === 'production'` reads resolved the wrong way at once: `/metrics` publicly readable (200, full registry — 404 on the other host), `/api/v1/debug-sentry` answering 500 with a filesystem stack trace, `XSRF-TOKEN` and the refresh cookie without `Secure`, no CSP, no COEP, and a 10,000/window rate limit instead of 100. All six verified live against both hosts. Vercel sets `VERCEL_ENV`, not `NODE_ENV`, so nothing failed — the build was green and the deploy said Ready. New `config/runtimeMode.ts` is the single source of truth: production when **either** signal says so, `useSecureCookies` true on any hosted deployment, `isDevelopment` true only off-platform; the mismatch is written to stderr at startup, logged when the server binds, and reported as `nodeEnvMismatch` in `/api/v1/health`. Ratchet test walks every non-test source file and fails on a raw `NODE_ENV` read outside a three-entry justified allow-list (verified by planting one). 🔴 **Still his:** set `NODE_ENV=production` on the `edu-scale-backend` Vercel project, and fix that project's `REDIS_URL` — its health has been `degraded` with `redis: error`. Write-up: `FINDINGS.md` #14 | `Backend/src/config/runtimeMode.ts` (new), `Backend/src/tests/security/runtimeMode.test.ts` (new), `Backend/src/main.ts`, `config/env.ts`, `config/swagger.ts`, `routes/{routes,healthCheckRoutes}.ts`, `middlewares/{csrfMiddleware,battleRateLimiter,errorHandler,errorMiddleware,metricsEndpoint}.ts`, `controllers/authController.ts`, `services/socket.ts`, `utils/logger.ts`, `FINDINGS.md` | ✅ Done |

### 2026-09-20 — /pricing sold two tiers that gate nothing

| Item | Files | Status |
|------|-------|--------|
| `/pricing` advertised **Pro Learner $29/mo** on six features and **EduScale Team $99/user/mo** on six more. Of the seventeen bullets across all three tiers, three were true, two were true but free to everyone, and **twelve described things that do not exist**: no course has ever been seeded (no course seeder, `CourseCard` imported nowhere, no `/courses` route), `Certificate`, `ApiKey`, `TeamProject` and `TeamProjectMember` are Prisma models with **zero code references**, `Mentorship` has a repository and no controller/route/UI, and there is no `Organization` model at all. The mechanism underneath: **`requirePro`/`requireTeam` are fully implemented, carry a 15-case test, and are applied to ZERO routes** — nothing in this product has ever been gated on a tier. Nobody was charged: the Stripe price ids are unset in production, the button posted to the *frontend* origin (bare `axios`, not `useAxios`) where no route exists, it sent no `Authorization` header, and `/subscription/success`, `/subscription/cancel` and `/settings/subscription` are not routes in this app. The page now shows one free tier listing only shipped features, plus a **"Paid plans — not available yet"** card with a disabled button; the billing backend is untouched. The landing showcase was making the same class of claim (mock interviews, job placement, workshops, prizes, certificates) and was corrected against the code, and the FAQ cost answer — which had already been corrected once in the *opposite* direction — now matches. **Guard: `no-scale-claims.test.ts` scanned prose only, so the rendered pages it existed to protect were outside its scope.** It now also scans the marketing UI for named features nothing implements (a page may name one only on a line that says it is not built), and asserts the invariant that would have caught this on day one: **if `/pricing` charges money, at least one non-test file under `Backend/src` must apply `requirePro`/`requireTeam`.** That reads the backend for call sites instead of restating a string on the page, so it cannot go stale against the value it guards. Verified failing on the pre-fix copy (14 findings on `/pricing`, 8 on the showcase, 1 on the landing page, plus the invariant) and against a planted mutant. Per-tier cost of bringing each cut line back: `docs/PRICING-GROUND-TRUTH.md` | `Frontend/src/app/pricing/page.tsx`, `Frontend/src/components/ui/stats-showcase.tsx`, `Frontend/src/app/page.tsx`, `Frontend/src/app/faq/faqs.ts`, `Frontend/src/lib/no-scale-claims.test.ts`, `docs/PRICING-GROUND-TRUTH.md` | ✅ Done |

### 2026-09-20 — The battle engine's lock guarded the wrong side of the decision

| Item | Files | Status |
|------|-------|--------|
| The portfolio says the Redlock sits "around the battle start, submit-answer and complete handlers, **so two instances can't both drive the same transition**." The lock is real; that sentence was false for the transition it names first. **`startBattle` read the battle, evaluated all five guards including `status !== 'LOBBY'`, and only THEN took the lock — around nothing but a bare `prisma.battle.update`.** Two callers both read LOBBY, both pass, then queue politely for the lock and both transition; the lock made the double-start orderly. The update carried no condition either, so a stalled start could flip a **COMPLETED** battle back to IN_PROGRESS. **`completeBattle` had no idempotency check at all**, and `endBattle` calls `applyBattleResult`, which is `games_played: { increment: 1 }` + Elo recomputed from the *current* rating — so a second completion inflated every player's record permanently. Two paths reach `endBattle` and both check `checkAllParticipantsDone` before clearing the timer; in a two-player battle where both answer the last question at once, **both** complete it. Reproduced: two concurrent calls → **two** rating updates, now one. **The lock could also expire mid-write** — a 15 s lock around a Prisma transaction whose own timeout was also 15 s, with `maxWait` counted separately, and `redlock.acquire()` never extends (`automaticExtensionThreshold` is read only by `redlock.using()`, which nothing calls). Budgets moved to `deadlines.ts` with the inequality asserted. **And a dead Redis was reported as a busy rival:** Redlock raises `ExecutionError` for both, and the handler answered 409 "Another action on this battle is already in progress" to an outage — measured, `votesAgainst` holds `ResourceLockedError` for contention and a connection `Error` for an outage, so contention is now "every vote against is a ResourceLockedError" and anything else is a 503. Every transition is now a compare-and-set (`updateMany where status`), correct even if the lock lapses. Also fixed: `KEYS eduscale:battle:users:*` on every disconnect, issued on the **adapter's publish connection** (replaced with a reverse index + one `SMEMBERS`); `sendStateToSocket` had **zero callers** while the frontend subscribed to `battle:state`, so reconnecting players saw nothing until the next question — on the last question, never; and `getWithLock`'s `finally` deleted a lock it had not acquired, so every waiter wiped the winner's. All 19 new tests verified failing against the pre-fix source. Write-up: `FINDINGS.md` #15 | `Backend/src/repositories/battleRepository.ts`, `Backend/src/services/battleSocket.ts`, `Backend/src/services/socket.ts`, `Backend/src/services/cacheService.ts`, `Backend/src/utils/deadlines.ts`, `Backend/src/tests/repositories/battleLockSemantics.test.ts` (new), `Backend/src/tests/services/{battleEndIdempotency,battleStateReplay,cacheLockOwnership}.test.ts` (new), `FINDINGS.md` | ✅ Done |

🔴 **Still his, and now urgent rather than cosmetic:** the `REDIS_URL` on the `edu-scale-backend`
Vercel project points at `first-pup-86652.upstash.io`, which **no longer resolves (NXDOMAIN)** — the
Upstash instance was deleted. That is why `/api/v1/health` has been `degraded` with `redis: error`.
With the lock fail-closed, **every battle start and every answer submission currently fails**; after
this PR they fail with an honest 503 instead of a misleading 409, but they still fail. Provisioning a
new Redis is the only fix.

---

### 2026-10-24 — Realtime host prepared (branch `feat/realtime-host`, not deployed)

| Item | Files | Status |
|------|-------|--------|
| Vercel serverless never calls `App.start()`, so `/socket.io` is 404 and the in-process battle timers (armed by REST calls) die with the function. Prepared a free long-lived host: Render web service + Render Key Value in Singapore via `render.yaml`, a `Backend/Dockerfile` that runs `node dist/main.js`. The frontend sends battle writes and all of `/matchmaking` to `NEXT_PUBLIC_REALTIME_API_BASE_URL` (reads stay on Vercel), points sockets there, and wakes the host on the first battle request. The socket handshake now uses the REST CORS matcher: wildcards work, and a blank list fails closed. `/health` reports `RENDER_GIT_COMMIT`. Comparison of 12 free options + owner steps: `Backend/docs/REALTIME_HOSTING.md`. 🔴 Owner: create the Render Blueprint and set two frontend env vars | `render.yaml`, `Backend/Dockerfile`, `Backend/.dockerignore`, `Backend/src/config/corsOrigins.ts`, `Backend/src/services/realtime/socketHandshake.ts`, `Backend/src/main.ts`, `Backend/src/utils/appVersion.ts`, `Frontend/src/lib/realtime-host.ts`, `Frontend/src/hooks/axios/httpClient.ts`, `Frontend/src/hooks/{useBattleWebSocket,useMatchmaking}.ts`, `Frontend/src/test/remoteTargets.ts` | ⏳ Prepared |

---

### 2026-10-25 — Realtime split proven locally, end to end

| Item | Files | Status |
|------|-------|--------|
| Two browser contexts play a ranked battle against the split production will use: a REST-only host (the Vercel app without `App.start()`, `/socket.io` 404) and `node dist/main.js`, with fake Supabase auth (own ES256 key) and local pg17/Redis. Matchmaking pairs them over the socket, lobby/ready/start arrive as events, a reload restores state, an unanswered question expires on the timer, the battle completes once and Elo applies once (`games_played` 1 each). Writes and matchmaking hit the realtime host, reads the REST host. 6/6. **Bug fixed:** a reload re-offered an already-answered question (resubmit = 409) because `battle:state` had no per-player answers; it now carries `my_answers`. Steps: `Backend/docs/REALTIME_HOSTING.md` "Local proof" | `Backend/qa/realtime/*`, `Backend/src/services/{battleSocket,socket}.ts`, `Backend/src/tests/services/{battleStateMyAnswers,battleStateReplay}.test.ts`, `Frontend/realtime-local/battle-realtime.spec.ts`, `Frontend/playwright.realtime.config.ts`, `Frontend/src/hooks/useBattleWebSocket.ts`, `Frontend/src/app/battle-zone/[id]/hooks/{restoredAnswers,restoredAnswers.test,useBattleDetail,useBattleSocketEvents}.ts` | ✅ Done (local) |

---

### 2026-10-25 — First-visit socket no longer strands a waiter

| Item | Files | Status |
|------|-------|--------|
| The socket handshake refused a user with no `User` row (created only by a REST call) and socket.io-client never retries a middleware refusal, so a brand-new waiter could miss `matchmaking:matched` for good. The handshake now creates the row through REST's `syncUser`, which survives the first-login race (#23-15: P2002 → winner's row; username clash → fresh suffix). Refusals carry `{ code, retryable }`; the client retries retryable ones with backoff and a fresh token, re-reads `/matchmaking/status` on every reconnect, and `/status` now carries a missed match (2 min). `/instant-battle` shows a reconnecting/unavailable notice with a Reconnect button. Reload workaround removed from the local proof; new `first-visit.spec.ts` makes the REST host fail until the row exists. Proof 7/7 default, 5/5 flags on; negative control fails on the old handshake. Details: `Backend/docs/REALTIME_HOSTING.md` "First-visit sockets" | `Backend/src/middlewares/authMiddleware.ts`, `Backend/src/services/realtime/socketHandshake.ts`, `Backend/src/services/matchmaking/matchmakingService.ts`, `Backend/src/tests/security/{socketFirstLogin,socketSuspendedAccount}.test.ts`, `Backend/src/tests/matchmaking/matchmakingMatchReplay.test.ts`, `Backend/qa/realtime/{restOnlyHost.mjs,run-local-proof.sh}`, `Frontend/src/hooks/useMatchmaking{,.test}.ts`, `Frontend/src/components/Battle/MatchmakingRadar{,.test}.tsx`, `Frontend/src/app/instant-battle/page.tsx`, `Frontend/realtime-local/{realtimeHelpers,battle-realtime.spec,battle-flow-options.spec,first-visit.spec}.ts` | ✅ Done (local) |

---

### 2026-10-25 — Fallback profile refetched; live-battle copy follows the realtime host

| Item | Files | Status |
|------|-------|--------|
| A failed first `/users/me` left `AuthContext` on a session fallback (Supabase id as `id`) for the whole session, so the battle page never recognised the creator (no "Open lobby"). It now retries with backoff (1–30 s) and on focus/visibility/online while on the fallback, exposes `userId` (null until the profile loads) and `profileStatus`, gives the fallback a blank `id`, and shows a quiet Retry notice after two failures. Every id comparison moved to `userId`; a source guard fails on `.id` read off `useAuth().user`. The first-visit proof now opens the lobby, starts and answers with the first `/users/me` failing: 8/8 default, 6/6 flags on; it fails on the old frontend. `/pricing` and the FAQ claimed live battles, matchmaking and leaderboards while production has no realtime host (`/socket.io` 404 on Vercel); the copy now comes from `lib/battle-claims.ts`, "coming soon" unless the build has `NEXT_PUBLIC_REALTIME_API_BASE_URL`. The leaderboard goes with them, because battle Elo is its only writer. `no-scale-claims.test.ts` renders both states. llms.txt and README state the hosting status | `Frontend/src/contexts/AuthContext{,.test}.tsx`, `Frontend/src/contexts/authUserId.guard.test.ts`, `Frontend/src/lib/battle-claims.ts`, `Frontend/src/lib/no-scale-claims.test.ts`, `Frontend/src/app/{pricing/page.tsx,faq/faqs.ts}`, id call sites under `Frontend/src/app/{battle-zone,admin,dashboard}`, `Frontend/src/components/Battle/BattleList.tsx`, `Frontend/src/hooks/useBattleWebSocket.ts`, `Frontend/realtime-local/first-visit.spec.ts`, `Backend/docs/REALTIME_HOSTING.md`, `README.md`, `Frontend/public/llms.txt` | ✅ Done (local) |

---

### 2026-12-05 — SEO / a11y / performance / security audit (branch `fix/audit-2026-12`, not merged)

| Item | Files | Status |
|------|-------|--------|
| Frontend sent no security headers (framing, nosniff, referrer); now served from `next.config.mjs` `headers()`, CSP limited to non-loading directives. High prod advisories in both apps closed without `npm audit fix` (which added a critical `cross-spawn`); `next` 16.4.6; `engine.io-client → ws ^8.23.0` override. robots rules lost the trailing slash that left `/dashboard` etc. unblocked; `/auth/*` pages are `noindex` instead of Disallowed. `/auth/login` SSR'd only the loader (GuestGuard during `loading` + `useSearchParams` bailout); hero text SSR'd at opacity 0; particles deferred. Dark roadmap tag contrast 4.31 → 6.67, heading order, duplicate `<main>`, FAQ regions. Numbers, dismissals and open items: `docs/AUDIT-2026-12.md` | `Frontend/next.config.mjs`, `Frontend/src/lib/security-headers*`, `Frontend/src/app/robots{,.test}.ts`, `Frontend/src/app/auth/**`, `Frontend/src/components/{guards,Landing,Roadmap,Footer}/**`, `Frontend/src/app/{about,faq,pricing}/*`, both `package.json`/lockfiles, `docs/AUDIT-2026-12.md` | ⏳ Branch pushed |

---

### 2026-12-06 — QA pass: live smoke, logged-in local E2E, fixes (PR #56, merged)

| Item | Files | Status |
|------|-------|--------|
| Feature × check matrix and what a live visitor saw: `docs/QA_TEST_PLAN.md`. Live smoke (anonymous, read-only, 2 widths × 2 themes) `Frontend/tests/live/` + `playwright.live.config.ts`. Logged-in E2E on a local stack (fake Supabase auth with password grant and roles, pg17 `eduscale_qa_e2e`, Redis DB 7, backend with Socket.io, ports 3401–3403) `Frontend/e2e-local/` + `Backend/qa/local-stack/run-local-stack.sh`; how to run: `Frontend/e2e-local/README.md`. Fixed: roadmap list filters sent values the API 400s, and the filter row overflowed a phone; the logger threw on AxiosError meta (Run Code printed "Converting circular structure"), and a rejected Judge0 key answered 401, which signs the user out (now 503); "Write an Article" listed ADMIN-only topics and existed only in the empty state; four pages drew a second navbar; three nested a second `<main>`; the admin Moderation tab and "Articles" count read the unwritten `Content` table; students were offered roadmap creation the API refuses; like/bookmark counts reset on enrolling; `/placement-preparation` hydration error (nested `<a>`) | see `docs/QA_TEST_PLAN.md` | ✅ Merged (#56) |

---

### 2026-12-06 — Battles without a long-lived server (branch `feat/realtime-serverless`, not merged)

| Item | Files | Status |
|------|-------|--------|
| `REALTIME_TRANSPORT=supabase` (frontend `NEXT_PUBLIC_REALTIME_TRANSPORT`, both default `socketio`) runs battles on Vercel serverless with no new account: Postgres is the only state, each question's window is a pure function of `start_time` + time limits (checked on read/write, no timers), every transition is a conditional UPDATE (no Redlock), answer time is measured by the server, and Supabase Realtime broadcast carries state-free "re-read" hints on public channels. `GET /battles/:id/live` returns the snapshot; the browser driver replays snapshot differences as the socket events the page already handles, re-reading on a hint, at the next deadline and every 5 s. No migration. Design, failure modes, owner steps: `docs/REALTIME_ON_SERVERLESS.md` | `Backend/src/services/realtime/{battleClock,hintPublisher,serverlessBattle}.ts`, `Backend/src/controllers/battleControllers.ts`, `Backend/src/routes/battleRoutes.ts`, `Backend/src/services/matchmaking/matchmakingService.ts`, `Backend/src/tests/realtime/*`, `Backend/src/tests/matchmaking/matchmakingServerless.test.ts`, `Frontend/src/lib/{realtime-transport,realtime-host,battle-claims}.ts`, `Frontend/src/lib/live-battle/*`, `Frontend/src/hooks/{useBattleWebSocket,useMatchmaking}.ts` | ⏳ Branch pushed |
| Made shippable on `feat/realtime-ship` (merged with the QA pass): **rate limits** — the one 100-per-IP/15 min budget would refuse a player mid-battle (30–50 `/live` reads per battle, 36+ on the 5 s poll, 20/min from the matchmaking poll); `GET /battles/:id/live` and `GET /matchmaking/status` now have their own budgets, a 3000/IP ceiling before auth and 600 per signed-in user after it, while writes, auth and every other route keep 100/IP. `/instant-battle` polls every 15 s instead of 3 s while its live channel is connected. **Lobby bug** found by the new browser E2E: the driver replayed the first snapshot's `battle:state` to listeners registered later, and the page re-registers on every change, so both players were sent back to the lobby when the battle started. **Browser E2E** for `QA_REALTIME=supabase` with no Realtime at all (broadcasts refused, no websocket): two browsers, 8 questions on the 5 s poll, completes once, Elo once, no 429, per-player requests under the production budgets. Flags still default to `socketio` | `Backend/src/middlewares/apiRateLimit.ts`, `Backend/src/main.ts`, `Backend/src/routes/{battleRoutes,matchmakingRoutes}.ts`, `Backend/src/tests/security/liveReadRateLimit.test.ts`, `Frontend/src/hooks/useMatchmaking{,.test}.ts`, `Frontend/src/lib/live-battle/liveBattleDriver{,.test}.ts`, `Frontend/e2e-local/battle-supabase.spec.ts`, `Backend/qa/local-stack/run-local-stack.sh`, `Backend/qa/realtime/fakeSupabaseAuth.mjs`, `docs/REALTIME_ON_SERVERLESS.md` "Rate limits" | ⏳ PR open |

---

## Remaining P0 Blockers (as of end of Session 3)

### Phase 1 — Infrastructure
- [ ] N+1 query audit on top 5 heaviest endpoints
- [ ] PgBouncer connection pooling (pool_mode=transaction, pool_size=20+)

### Phase 2 — Reliability
- [ ] Wire Sentry in frontend (`NEXT_PUBLIC_SENTRY_DSN` + `sentry.client.config.ts`)

### Phase 3 — Security
- [ ] Fix Google OAuth (wrong Supabase project configured)
- [ ] Resource ownership validation on write operations (`req.user.id === resource.userId`)
- [ ] Secrets scan + rotation (`git log -S` + `gitleaks`)
- [ ] JWT refresh token rotation (short-lived access 15m + long-lived refresh 7d httpOnly)

### Phase 5 — CI/CD
- [ ] Branch protection on `main` — 🔒 **blocked by plan tier, not by effort.** Checked via the API: EduScale is private and GitHub answers *"Upgrade to GitHub Pro or make this repository public to enable this feature"* (403). The public mirror DevScale is unprotected (404) but protecting a mirror buys nothing, since work lands on the private remote first. Options are GitHub Pro, or accept the risk and rely on CI being green before merge.
- [x] `npm audit --audit-level=high` in CI pipeline — **done, and verified 2026-09-13**: two BLOCKING jobs (`Backend — security audit`, `Frontend — security audit`) run `npm audit --omit=dev --audit-level=high`, plus a non-blocking full-tree scan. It gates on what SHIPS on purpose; the full tree is dominated by build tooling and holding a release to it recreates the always-red job this repo already had to correct.
- [ ] Staging environment

---

## Key Decisions Made

| Decision | Reason |
|----------|--------|
| Fail-open on Redis blocklist check | Don't lock users out if Redis is down |
| SHA-256 hash tokens as cache/blocklist keys | Never store raw JWTs as Redis keys |
| `sanitize-html` over `dompurify` | Node-native, no jsdom dependency |
| AsyncLocalStorage for requestId propagation | No function signature changes needed |
| Socket.io in-memory Map fallback | Degrade gracefully if Redis pub/sub fails |
| PM2 cluster `instances: 'max'` | One worker per vCPU, zero-downtime reload with `pm2 reload` |
| Roadmap cache TTL 24h for guests, 5m for auth | Guest lists are stable; auth lists include personalized data |
| `authorizeRoles` over `requirePermission` | RBAC permission system not fully implemented; role check is immediate protection |
