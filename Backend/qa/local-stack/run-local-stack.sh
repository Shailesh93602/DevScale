#!/usr/bin/env bash
# Full local stack for the logged-in E2E suite: fake Supabase auth, the real backend with Socket.io,
# a production build of the frontend, local pg17 + Redis. Never reads Backend/.env. See Frontend/e2e-local/README.md.
# Usage: run-local-stack.sh up | test | down   (QA_REALTIME=supabase: battles on the serverless transport)
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
PG_PORT="${QA_PG_PORT:-5434}"
DB="${QA_DB:-eduscale_qa_e2e}"
REDIS_DB="${QA_REDIS_DB:-7}"
FRONT_PORT=3401 API_PORT=3402 AUTH_PORT=3403
RUN_DIR="${QA_RUN_DIR:-/tmp/eduscale-local-stack}"
DB_URL="postgresql://${USER}@127.0.0.1:${PG_PORT}/${DB}"
SKIP_BUILD="${SKIP_BUILD:-0}"
REALTIME="${QA_REALTIME:-socketio}"

case "$REALTIME" in socketio | supabase) ;; *) echo "QA_REALTIME must be socketio or supabase" >&2; exit 2 ;; esac

case "$DB" in *_test | *_e2e) ;; *) echo "QA_DB must end in _test or _e2e" >&2; exit 2 ;; esac
[ "$REDIS_DB" != "0" ] || { echo "refusing Redis DB 0" >&2; exit 2; }

down() {
  [ -f "$RUN_DIR/pids" ] && while read -r p; do kill "$p" 2>/dev/null || true; done <"$RUN_DIR/pids"
  rm -f "$RUN_DIR/pids"
}

wait_for() { # url, name
  for _ in $(seq 1 120); do curl -sf -o /dev/null "$1" && return 0; sleep 1; done
  echo "$2 did not come up; logs in $RUN_DIR" >&2; exit 1
}

up() {
  for port in $FRONT_PORT $API_PORT $AUTH_PORT; do
    if lsof -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then echo "port $port is busy" >&2; exit 1; fi
  done
  mkdir -p "$RUN_DIR"
  # The backend runs from here, so Backend/.env (production) is never loaded.
  cat >"$RUN_DIR/.env" <<EOF
NODE_ENV=development
DATABASE_URL=$DB_URL
DIRECT_URL=$DB_URL
SUPABASE_URL=http://127.0.0.1:$AUTH_PORT
SUPABASE_PUBLISHABLE_KEY=local-fake-publishable-key
REDIS_URL=redis://127.0.0.1:6379/$REDIS_DB
CORS_ORIGIN=http://127.0.0.1:$FRONT_PORT
API_URL=http://127.0.0.1:$API_PORT
REALTIME_TRANSPORT=$REALTIME
EOF

  cd "$REPO/Backend"
  export DATABASE_URL="$DB_URL" DIRECT_URL="$DB_URL"
  # migrate status exits non-zero while migrations are pending; only its datasource line matters here.
  local status; status="$(npx prisma migrate status 2>&1 || true)"
  grep -F "\"$DB\"" <<<"$status" | grep -qF "127.0.0.1:$PG_PORT" \
    || { echo "prisma datasource is not the local database; refusing" >&2; exit 2; }
  npx prisma migrate deploy >/dev/null
  (cd "$RUN_DIR" && E2E_FAKE_AUTH_URL="http://127.0.0.1:$AUTH_PORT" node "$REPO/Backend/qa/seed-e2e.mjs")
  redis-cli -n "$REDIS_DB" flushdb >/dev/null
  unset DATABASE_URL DIRECT_URL

  local front_env=(
    NEXT_PUBLIC_SUPABASE_URL="http://127.0.0.1:$AUTH_PORT"
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=local-fake-publishable-key
    NEXT_PUBLIC_API_BASE_URL="http://127.0.0.1:$API_PORT/api/v1"
    NEXT_PUBLIC_REALTIME_API_BASE_URL="http://127.0.0.1:$API_PORT/api/v1"
    NEXT_PUBLIC_WS_URL=
    NEXT_PUBLIC_SENTRY_DSN=
    SENTRY_AUTH_TOKEN=
    NEXT_PUBLIC_REALTIME_TRANSPORT="$REALTIME"
  )
  # NEXT_PUBLIC_* is baked into the build, so a reused build must be of the same transport.
  if [ "$SKIP_BUILD" = "1" ] && [ "$(cat "$RUN_DIR/frontend-transport" 2>/dev/null)" != "$REALTIME" ]; then
    echo "the last frontend build was not QA_REALTIME=$REALTIME; rebuild without SKIP_BUILD" >&2; exit 2
  fi
  if [ "$SKIP_BUILD" != "1" ]; then
    echo "▶ building backend and frontend (transport: $REALTIME)"
    npm run build:local >"$RUN_DIR/backend-build.log" 2>&1
    (cd "$REPO/Frontend" && env "${front_env[@]}" npx next build >"$RUN_DIR/frontend-build.log" 2>&1)
    echo "$REALTIME" >"$RUN_DIR/frontend-transport"
  fi

  : >"$RUN_DIR/pids"
  FAKE_AUTH_PORT=$AUTH_PORT node qa/realtime/fakeSupabaseAuth.mjs >"$RUN_DIR/auth.log" 2>&1 &
  echo $! >>"$RUN_DIR/pids"
  (cd "$RUN_DIR" && PORT=$API_PORT exec node "$REPO/Backend/dist/main.js") >"$RUN_DIR/backend.log" 2>&1 &
  echo $! >>"$RUN_DIR/pids"
  (cd "$REPO/Frontend" && exec env "${front_env[@]}" ./node_modules/.bin/next start -H 127.0.0.1 -p $FRONT_PORT) \
    >"$RUN_DIR/frontend.log" 2>&1 &
  echo $! >>"$RUN_DIR/pids"

  wait_for "http://127.0.0.1:$AUTH_PORT/auth/v1/.well-known/jwks.json" "fake auth"
  wait_for "http://127.0.0.1:$API_PORT/api/v1/health" "backend"
  wait_for "http://127.0.0.1:$FRONT_PORT/" "frontend"
  curl -sf -o /dev/null "http://127.0.0.1:$API_PORT/socket.io/?EIO=4&transport=polling" \
    || { echo "backend serves no socket.io" >&2; exit 1; }
  echo "▶ stack up: frontend :$FRONT_PORT, backend :$API_PORT, fake auth :$AUTH_PORT, db $DB, redis db $REDIS_DB, transport $REALTIME"
}

case "${1:-}" in
  up) up ;;
  down) down ;;
  test)
    trap down EXIT
    up
    cd "$REPO/Frontend"
    QA_DATABASE_URL="$DB_URL" QA_REALTIME="$REALTIME" npx playwright test -c playwright.local.config.ts "${@:2}"
    ;;
  *) echo "usage: $0 up|test|down" >&2; exit 2 ;;
esac
