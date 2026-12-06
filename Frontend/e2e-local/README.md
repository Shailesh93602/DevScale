# End-to-end suites added in the December 2026 QA pass

Two suites. The feature matrix they implement is `docs/QA_TEST_PLAN.md`.

## 1. Live smoke (`tests/live/live-smoke.spec.ts`)

Anonymous and read-only: no login, no form submissions, no writes. Safe against production.

```bash
cd Frontend
BASE_URL=https://eduscale.vercel.app npx playwright test -c playwright.live.config.ts
```

Four projects: desktop 1366 px and phone 390 px, each in light and dark (the theme follows the
system colour scheme). If Playwright's bundled Chromium is not installed, point `CHROMIUM_PATH`
at any Chromium binary.

Checks per public page: 200, real text in `<main>`, a visible `<h1>`, no uncaught error, no
console error, no failed request, no broken image, no sideways scroll. Then: every same-origin
link on those pages resolves, the auth pages render their forms, every gated page redirects to
`/auth/login?callbackUrl=…`, and an unknown URL is a 404 page.

## 2. Logged-in E2E on a local stack (`e2e-local/`)

Everything runs on this machine. The backend is started from a temporary directory with its
own `.env`, so `Backend/.env` (production) is never loaded.

| Piece                                                           | Where            |
| --------------------------------------------------------------- | ---------------- |
| Frontend (`next start`, production build)                       | `127.0.0.1:3401` |
| Backend (`node dist/main.js`, with Socket.io)                   | `127.0.0.1:3402` |
| Fake Supabase auth (`Backend/qa/realtime/fakeSupabaseAuth.mjs`) | `127.0.0.1:3403` |
| Postgres 17 with pgvector, database `eduscale_qa_e2e`           | `127.0.0.1:5434` |
| Redis, DB 7                                                     | `127.0.0.1:6379` |

```bash
# Postgres 17 on 5434 (pgvector is only built for 17/18):
/opt/homebrew/opt/postgresql@17/bin/pg_ctl -D /opt/homebrew/var/postgresql@17 -o "-p 5434" -l /tmp/pg17.log start

cd Backend
./qa/local-stack/run-local-stack.sh test        # build, migrate, seed, start, run the suite, stop
# or, to iterate:
./qa/local-stack/run-local-stack.sh up          # SKIP_BUILD=1 reuses the last build
cd ../Frontend && npx playwright test -c playwright.local.config.ts
cd ../Backend && ./qa/local-stack/run-local-stack.sh down
```

Serverless battle transport: `QA_REALTIME=supabase ./qa/local-stack/run-local-stack.sh test battle-supabase`
builds both apps with `REALTIME_TRANSPORT=supabase` / `NEXT_PUBLIC_REALTIME_TRANSPORT=supabase`
and runs that spec (`battle.spec.ts`, which needs Socket.io, skips itself). `SKIP_BUILD=1`
refuses a build of the other transport.

The script refuses a database not named `*_test`/`*_e2e`, refuses Redis DB 0, and checks the
datasource line of `prisma migrate status` before migrating. The seed is
`Backend/qa/seed-e2e.mjs` in fake-auth mode (`E2E_FAKE_AUTH_URL`): four users
(`student`, `student2`, `admin`, `moderator` at `@qa.example.com`, fixed ids) plus a roadmap,
topic, eight-question quiz, challenges and a published article.

Sign-in: specs mint a session from the fake auth server and set the `@supabase/ssr` cookie
(`signedInPage`). `auth.spec.ts` also drives the real login form; the fake server accepts the
password `local-qa-password` for any user it has issued a session to.

| Spec                      | Covers                                                                                                                                                                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `auth.spec.ts`            | form sign-in honours `callbackUrl`, wrong password, register → verify-email, forgot password, guest-only redirect, logout, student refused `/admin`                                                                                                                                  |
| `page-health.spec.ts`     | every signed-in page (student) and `/admin`, `/moderate` (admin): no console error, no failed request                                                                                                                                                                                |
| `learning.spec.ts`        | like + enrol (counts survive enrolling), mark topic complete, quiz submitted and scored, Monaco editor + Run, profile edit, roadmap creation (moderator yes, student not offered)                                                                                                    |
| `admin.spec.ts`           | overview counts match the DB, student article → admin approves from the console → audited, role change and user delete → audited, student refused admin APIs                                                                                                                         |
| `battle.spec.ts`          | wizard-created battle, join, lobby, ready, start, eight questions answered by two browsers over Socket.io, completes once, Elo applied once                                                                                                                                          |
| `battle-supabase.spec.ts` | only with `QA_REALTIME=supabase`: the same battle on the serverless transport with no Realtime at all (broadcasts refused, no websocket), so both browsers run on the 5 s `/live` poll; completes once, Elo once, no 429, per-player request counts under the production rate limits |
| `ai.spec.ts`              | AI provider **skipped**: no Gemini key locally. Settings says keys cannot be saved; tutor, hint and code review answer a clean 4xx/503                                                                                                                                               |

Not covered locally: code execution (Judge0 is a metered external API; `Run Code` is asserted to
fail honestly), Google OAuth, real email delivery, Stripe.
