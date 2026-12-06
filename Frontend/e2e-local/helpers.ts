import { createRequire } from 'node:module';
import path from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';

// Local stack only (Backend/qa/local-stack/run-local-stack.sh): fake auth, local pg17.
export const AUTH_URL = 'http://127.0.0.1:3403';
export const API = 'http://127.0.0.1:3402/api/v1';
const DB_URL =
  process.env.QA_DATABASE_URL ||
  `postgresql://${process.env.USER}@127.0.0.1:5434/eduscale_qa_e2e`;

// Same identities Backend/qa/seed-e2e.mjs seeds in fake-auth mode.
export const USERS = {
  student: { n: 1, role: undefined, first: 'Test', last: 'Student' },
  student2: { n: 2, role: undefined, first: 'Battle', last: 'Player' },
  admin: { n: 3, role: 'ADMIN', first: 'Admin', last: 'User' },
  moderator: { n: 4, role: 'MODERATOR', first: 'Moderator', last: 'User' },
} as const;
export type UserKey = keyof typeof USERS;

export const subOf = (key: UserKey) =>
  `00000000-0000-4000-8000-${String(USERS[key].n).padStart(12, '0')}`;

interface Session {
  access_token: string;
}

export async function sessionFor(
  key: UserKey | { sub: string; email: string },
) {
  const body =
    typeof key === 'string'
      ? {
          sub: subOf(key),
          email: `${key}@qa.example.com`,
          first_name: USERS[key].first,
          last_name: USERS[key].last,
          role: USERS[key].role,
        }
      : { ...key, first_name: 'Fresh', last_name: 'Visitor' };
  const res = await fetch(`${AUTH_URL}/__test/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.ok).toBe(true);
  return (await res.json()) as Session;
}

const COOKIE_CHUNK = 3180;

/** A browser page signed in as `key`: @supabase/ssr reads its session from this cookie. */
export async function signedInPage(
  browser: Browser,
  key: UserKey | { sub: string; email: string },
): Promise<{ page: Page; token: string; problems: Problems }> {
  const session = await sessionFor(key);
  const name = `sb-${new URL(AUTH_URL).hostname.split('.')[0]}-auth-token`;
  const value =
    'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url');
  const chunks =
    value.length <= COOKIE_CHUNK
      ? [{ name, value }]
      : (value.match(new RegExp(`.{1,${COOKIE_CHUNK}}`, 'g')) ?? []).map(
          (v, i) => ({ name: `${name}.${i}`, value: v }),
        );
  const context = await browser.newContext({
    viewport: test.info().project.use.viewport ?? undefined,
  });
  const host = new URL(test.info().project.use.baseURL as string).hostname;
  await context.addCookies(
    chunks.map((c) => ({
      ...c,
      domain: host,
      path: '/',
      sameSite: 'Lax' as const,
    })),
  );
  const page = await context.newPage();
  return { page, token: session.access_token, problems: watch(page) };
}

export interface Problems {
  pageErrors: string[];
  consoleErrors: string[];
  failedResponses: string[];
}

export function watch(page: Page): Problems {
  const p: Problems = {
    pageErrors: [],
    consoleErrors: [],
    failedResponses: [],
  };
  page.on('pageerror', (e) => p.pageErrors.push(e.message.slice(0, 300)));
  page.on('console', (m) => {
    if (m.type() === 'error') p.consoleErrors.push(m.text().slice(0, 300));
  });
  page.on('response', (r) => {
    if (r.status() >= 400) {
      p.failedResponses.push(
        `${r.request().method()} ${r.url()} ${r.status()}`,
      );
    }
  });
  return p;
}

export async function settle(page: Page) {
  await page
    .waitForLoadState('networkidle', { timeout: 15_000 })
    .catch(() => {});
}

/** Authenticated API call, the way the frontend makes it (bearer + double-submit CSRF). */
export async function api(
  page: Page,
  token: string,
  method: string,
  route: string,
  data?: unknown,
) {
  return page.request.fetch(API + route, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'x-xsrf-token': 'qa-csrf',
      Cookie: 'XSRF-TOKEN=qa-csrf',
    },
    data: data as Record<string, unknown> | undefined,
  });
}

export interface PgClient {
  connect(): Promise<void>;
  end(): Promise<void>;
  query<R = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: R[] }>;
}

/** Direct DB reads for outcome assertions; refuses anything but the local QA database. */
export async function db(): Promise<PgClient> {
  const u = new URL(DB_URL);
  if (
    !['127.0.0.1', 'localhost'].includes(u.hostname) ||
    !/_(test|e2e)$/.test(u.pathname)
  ) {
    throw new Error(`refusing non-local database ${u.host}${u.pathname}`);
  }
  const backendRequire = createRequire(
    path.join(__dirname, '..', '..', 'Backend', 'package.json'),
  );
  const pg = backendRequire('pg') as {
    Client: new (o: { connectionString: string }) => PgClient;
  };
  const client = new pg.Client({ connectionString: DB_URL });
  await client.connect();
  return client;
}

export async function userRow(client: PgClient, key: UserKey) {
  const { rows } = await client.query<{ id: string; username: string }>(
    'SELECT id, username FROM "User" WHERE supabase_id = $1',
    [subOf(key)],
  );
  return rows[0];
}
