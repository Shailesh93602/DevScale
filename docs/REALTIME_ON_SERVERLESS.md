# Battles without a long-lived server (`REALTIME_TRANSPORT=supabase`)

**Status (2026-12-06):** built on branch `feat/realtime-serverless`, made shippable on
`feat/realtime-ship` (rate limits, a lobby bug, a browser E2E), not merged, not deployed.
Default stays `socketio`, so nothing changes until both env vars below are set.

## Verdict

Feasible with what the project already has. **No new account is needed.**

- Supabase Realtime is part of every Supabase plan, Free included. The Free limits are 200
  concurrent connections, 100 messages/s, 100 channel joins/s and a 256 KB broadcast payload
  ([limits](https://supabase.com/docs/guides/realtime/limits)).
- Both apps already hold the Supabase URL and publishable key: the frontend for auth, the backend
  for token checks. A server can broadcast with one REST call
  ([broadcast](https://supabase.com/docs/guides/realtime/broadcast)), so a Vercel function opens no socket.
- The battle timers do **not** need a host. Each question's window is a pure function of the start
  instant and the question time limits, so any request can compute it.
- **Not verified:** the live project's Realtime settings. Public channels need "Allow public access"
  on (the default). If it is off, hints are refused, and battles still work on the 5 s poll.
  No traffic was sent to the production project.

`Backend/docs/REALTIME_HOSTING.md` said a managed realtime service "fixes sockets only; the timers
would still need a host". That holds for the timer design as written. Deadlines remove the need.

## How battles use sockets today (`socketio`)

| Piece         | Where                                                          | What it does                                                                                                                                                           |
| ------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Room events   | `services/battleSocket.ts` → `socket.ts` `emitToRoom`          | `battle:status_changed`, `countdown`, `started`, `question`, `timer_tick`, `score_update`, `completed`, `participant_joined/ready/left`, `state` (reconnect replay)    |
| Private event | `emitToUser`                                                   | `battle:answer_result` (also in the HTTP response) and `matchmaking:matched`                                                                                           |
| Timers        | `battleSocket.ts`, in process                                  | scheduled lobby, lobby countdown, a 1 s tick, auto-advance at `time_limit + 500 ms`, a 2 s start delay. A REST call arms them, so they must run where the request ran. |
| Locks         | `repositories/battle/lock.ts` (Redlock on Redis)               | serializes start, answer (rank recalculation) and completion. Every transition is also a compare-and-set (`FINDINGS.md` #15).                                          |
| Scoring       | `repositories/battle/gameplay.ts` `recordAnswer`, `scoring.ts` | server-side correctness and points. **The answer time is the client's `time_taken_ms`.**                                                                               |
| Completion    | `completeBattle` CAS → `applyBattleResult`                     | Elo exactly once                                                                                                                                                       |
| Matchmaking   | `services/matchmaking/matchmakingService.ts`                   | Redis sorted-set queue and a Redlock per pair. The waiter learns of a match by socket or the 3 s `/matchmaking/status` poll.                                           |

Must stay server-authoritative: correctness, points, answer timing, question order, the open
window, the winner and Elo. Clients may only ask "what is the state now" and submit answers.

## Design

### Transport: Supabase Realtime broadcast, as hints only

- Topics: `eduscale:battle:<battleId>` and `eduscale:user:<supabaseAuthId>`.
- Events: `battle:changed` with `{ battle_id, reason, at }`, and `matchmaking:matched` with `{ at }`.
- Sent by `services/realtime/hintPublisher.ts` with one `POST /realtime/v1/api/broadcast`. The
  timeout is 3 s (`deadlines.ts`). It never throws; a failure is logged.
- **The channels are public, so anyone with the publishable key can listen and send.** That is
  why a hint carries no state. The client answers every hint by re-reading the API. A forged
  hint costs one extra GET. It cannot move a timer, change a score or announce a winner. The
  answer verdict stays in the HTTP response.
- Postgres Changes was rejected. It needs the battle tables in the `supabase_realtime`
  publication plus RLS policies (a migration), and it would stream row data to the browser.

### State and authority: Postgres plus the existing API routes

- `Battle.start_time` holds the instant question 0 opens. Manual start sets it to now + 2 s,
  matchmaking auto-start to now + 10 s. A scheduled battle already has it.
  Reusing this column means **no migration**.
- `GET /battles/:id/live` (optional auth) applies any due transition, then returns a snapshot:

  - `status`
  - `server_now`
  - `starts_at`
  - the open `question` (`id`, `index`, `opens_at`, `ends_at`)
  - `next_check_at`
  - `leaderboard`
  - `participants`
  - the caller's `my_answers`

  It answers 404 unless the transport is `supabase`.

- `POST /battles/answer` uses the server clock. `time_taken_ms` = now − `opens_at`, capped at the
  limit, and the client's figure is ignored. An answer is accepted from `opens_at` to
  `ends_at` + 2 s; earlier gets 409, later gets 400. The same `recordAnswer` scores it.

### Atomicity: conditional updates replace Redlock

| Transition | Statement                                                                                                                                                                                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| start      | `UPDATE battle SET status='IN_PROGRESS', start_time=… WHERE id=? AND status='LOBBY' AND user_id=?`, then the guards (seats, ready, questions) in the same transaction. A failed guard rolls the claim back.                                                                                 |
| auto-start | `… WHERE status IN ('WAITING','LOBBY') AND current_participants >= 2`                                                                                                                                                                                                                       |
| answer     | `UPDATE battle SET updated_at=now() WHERE id=? AND status='IN_PROGRESS'` opens the transaction. It refuses a finished battle and holds the row lock, so answers to one battle and its completion serialize inside Postgres. The `(question_id, user_id)` unique index stops double answers. |
| complete   | `UPDATE … SET status='COMPLETED' WHERE status='IN_PROGRESS'`. Only the winner of that update writes the winner, the final leaderboard and Elo.                                                                                                                                              |
| join       | unchanged: the existing conditional seat claim                                                                                                                                                                                                                                              |

A row lock is released on commit or rollback. It cannot expire mid-write, which a Redlock TTL could.

### Timers: deadlines checked on read and write

`services/realtime/battleClock.ts`:

- Question _i_ is open on `[T0 + Σlimits<i, T0 + Σlimits≤i)`.
- The battle can be finalized from the last close + 2 s.
- Nothing is scheduled. `syncBattle` runs on every `/live` read and finalizes once that instant
  has passed, or as soon as every active player has answered everything.
- A scheduled battle opens its lobby 60 s before `start_time` and starts at `start_time`, but only
  when read within 60 s of it, the same window the socket path honours.

The browser side is `Frontend/src/lib/live-battle/liveBattleDriver.ts`, plugged into
`useBattleSocket`. The battle page is unchanged. The driver re-reads `/live` at these moments:

- on a hint
- at `next_check_at` + 300 ms (converted with the measured clock skew)
- every 5 s as a fallback, or every 30 s while the hint channel is subscribed

It turns each difference between snapshots into the same socket events the page already handles
(`snapshotEvents.ts`). The 1 s `timer_tick` and `countdown` are computed locally from `ends_at`.

`/instant-battle` subscribes to its own user topic and re-reads `/matchmaking/status`, which
already carries a missed match.

## Failure modes

| Failure                                                                                   | What happens                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Realtime unreachable, hint lost, or channel refused                                       | The deadline re-read still advances questions on time. Roster and score changes arrive within the 5 s poll. Nothing is lost.                                                                            |
| Forged hint                                                                               | One extra GET                                                                                                                                                                                           |
| Function killed or timed out mid-request                                                  | The transaction rolls back. No timer exists to lose; the next read recomputes.                                                                                                                          |
| Two answers at once                                                                       | Serialized by the row lock; a double tap gets 409                                                                                                                                                       |
| Both players answer the last question together, or many readers pass the deadline at once | Several callers try to complete; one conditional update wins. Elo is applied once (tested with 5 readers and 8 finalizers).                                                                             |
| Everyone closes the tab before the end                                                    | The battle stays `IN_PROGRESS` until anyone, even an anonymous visitor, reads `/live`. Results and Elo are then applied late. A cron sweep would close that gap, but Vercel Hobby cron runs only daily. |
| Client clock wrong                                                                        | The snapshot carries `server_now`; display times are shifted and scoring never uses the client clock                                                                                                    |
| Answer after `ends_at` + 2 s                                                              | 400; it cannot change a frozen leaderboard                                                                                                                                                              |
| Postgres down                                                                             | Requests fail; there is no second copy of state to diverge                                                                                                                                              |
| Redis down                                                                                | Battles do not need Redis in this mode. Matchmaking's queue and lock, the rate limiters and the auth cache still use it, as today.                                                                      |

## Rate limits

The API used to have one budget: 100 requests per IP per 15 minutes in production. One
5-question battle costs 7 deadline reads, one read per hint and the slow poll, so about 30–50
`/live` reads while Realtime works and 36+ on the 5 s poll alone. The `/instant-battle` status
poll (every 3 s) reached the limit after about 5 minutes of waiting by itself. A player, or two
players behind one office NAT, would have been refused mid-battle.

`Backend/src/middlewares/apiRateLimit.ts` now keeps three Redis-backed budgets per 15 minutes:

| Budget | Applies to | Keyed by | Production | Where |
| ------ | ---------- | -------- | ---------- | ----- |
| general | every route except the two live reads: all writes, auth, page loads | IP | 100 (unchanged) | app-wide, before the routes |
| live-read ceiling | `GET /battles/:id/live`, `GET /matchmaking/status` | IP | 3000 | app-wide, before auth, so a flood of bad tokens is still capped |
| live-read per user | the same two routes | signed-in user id (IP when anonymous) | 600 | on the route, after auth |

- Only those two exact paths, GET or HEAD, case-sensitive, leave the general bucket. Any other
  spelling stays in it, so a mistake can only make a request stricter.
- The route limiters on writes are unchanged (battle create 5 / 15 min, join 10 / h,
  answer 20 / 5 min per IP; auth 5 / 15 min).
- A live read never spends the general budget, so polling cannot lock a player out of
  answering, and a burst of writes cannot stop the page from updating.
- 600 per user is about 0.67 reads per second sustained: a 5 s poll in two tabs plus every
  deadline and hint read fits with room to spare, and a script hammering one battle is refused.
- Redis down: every budget fails open, as the single limiter did.

Fewer reads in the first place:

- The battle driver re-reads every 30 s instead of 5 s while the hint channel is subscribed.
- `/instant-battle` polls `/matchmaking/status` every 15 s instead of 3 s while its live channel
  (the socket, or the Supabase user topic) is connected, and goes back to 3 s when it drops.

Measured in the browser E2E below, with the hints refused and the poll doing all the work, each
player sends well under both production budgets for a whole 8-question battle (the run prints
its counts).

## Differences from `socketio`

- `BATTLE_EARLY_ADVANCE` has no effect: questions follow the fixed schedule, as the socket path
  does by default. Early advance would need a persisted current index (a migration).
- Battle chat is not carried (the page renders none).
- Answer time is measured by the server. This closes the open review item where the client set
  its own time (`Backend/CLAUDE.md`, "server-side answer timing").

## Turning it on (owner)

1. Supabase dashboard → Realtime → Settings: confirm "Allow public access" is on (the
   default). If it is off, battles still work but update on the 5 s poll.
2. Vercel **backend** project (`edu-scale-backend`): add `REALTIME_TRANSPORT=supabase` and redeploy.
3. Vercel **frontend** project (`eduscale`): add `NEXT_PUBLIC_REALTIME_TRANSPORT=supabase`, leave
   `NEXT_PUBLIC_REALTIME_API_BASE_URL` unset, and redeploy. `NEXT_PUBLIC_*` is baked in at build.
   The `/pricing` and FAQ battle copy flips to "live" with it.

Do the backend first: in `socketio` mode `/live` answers 404.

To roll back, unset both variables and redeploy both projects.

## Tests

- `Frontend/e2e-local/battle-supabase.spec.ts`: two browsers play an 8-question battle against
  the local stack with `QA_REALTIME=supabase` (`Frontend/e2e-local/README.md`). The fake auth
  server has no websocket and answers every broadcast with 503, so the pages run on the deadline
  re-read and the 5 s poll alone. It asserts the battle completes once with the right scores and
  Elo once, the server tried to hint and was refused, no `/socket.io` traffic, no 429, no gap
  over 8 s between `/live` reads during play, and each player's requests under the production
  budgets.
- `Backend/src/tests/security/liveReadRateLimit.test.ts`: production budgets through the real
  limiter and the real battle and matchmaking routers. Two players behind one IP do three
  matchmaking waits and two full battles (over 400 requests) with no 429; one user past 600 live
  reads gets 429 while a neighbour on the same IP does not; anonymous reads are capped per IP;
  3000 unauthenticated status polls hit the IP ceiling before auth; 100 writes exhaust the
  general budget while live reads still answer. Mutation-checked: one shared bucket, per-IP
  keying, no IP ceiling, either route without the per-user limiter, and POST counted as a live
  read each fail at least one case.
- A bug the E2E found: the driver replayed the **first** snapshot's `battle:state` to every
  listener registered later, and the battle page re-registers its listeners on every state
  change, so both players were rolled back to the lobby the moment the battle started and never
  saw a question. Late listeners now get the state and question of the latest snapshot
  (`liveBattleDriver.test.ts`, fails on the old driver).

- `Backend/src/tests/realtime/serverlessBattle.db.test.ts` runs against a local Postgres through
  the real battle routes, with Redlock rigged to throw. It covers:
  - a two-player battle from join to Elo
  - countdown, then early (409) and late (400) answers
  - server-measured points
  - completion once under 5 concurrent readers
  - early completion when everyone has answered
  - a 6-way race for 2 seats
  - 5 concurrent starts
  - guard rollback
  - 8 concurrent finalizers
- Unit tests:
  - `battleClock.test.ts`
  - `hintPublisher.test.ts` (payload has no state; never throws; flag default)
  - `matchmakingServerless.test.ts`
  - Frontend `snapshotEvents`, `liveBattleDriver`, `matchHints`, `useBattleWebSocket.supabase`,
    and the `realtime-host` transport cases
- The suites were mutation-checked; each mutant failed at least one test:
  - complete without the status condition
  - start without the status condition
  - the client's time instead of the server's
  - no "not open yet" check
  - finalize without the grace
  - the controller answering via the socket path
- Not verified: a real Supabase Realtime connection. There is no local Realtime, and nothing was
  sent to the production project.
