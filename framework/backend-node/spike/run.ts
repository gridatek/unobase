/**
 * Spike checks (docs/better-auth.md, "First: a spike"), against the blank database in SPIKE_DATABASE_URL:
 *   node spike/run.ts
 * Prints one line per check: ok / FAIL, and notes.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { getMigrations } from 'better-auth/db/migration';
import { APIError } from 'better-auth/api';
import { Hono } from 'hono';

import { createAuth, type Sent } from './auth.ts';

const url = process.env['SPIKE_DATABASE_URL']!;
const sent: Sent[] = [];
const { auth, sql } = createAuth(url, sent);
let failures = 0;
const check = (name: string, ok: boolean, note = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${note ? `  (${note})` : ''}`);
};
const note = (text: string) => console.log(`     note: ${text}`);

// ---- 1. Tables in ub_auth, our names, uuid ids; the schema test ----------------------------------------------------
await sql.unsafe('DROP SCHEMA IF EXISTS ub_auth CASCADE');
await sql.unsafe(readFileSync(join(import.meta.dirname, 'schema.sql'), 'utf8'));
let plan = await getMigrations(auth.options, { throwOnUnsafe: false });
check(
  'schema test: our hand-written SQL matches',
  plan.toBeCreated.length === 0 && plan.toBeAdded.length === 0,
  [
    ...plan.toBeCreated.map((t) => `create ${t.table}`),
    ...plan.toBeAdded.map((t) => `add ${t.table}.${Object.keys(t.fields)}`),
  ].join('; '),
);
await sql.unsafe('ALTER TABLE ub_auth.sessions DROP COLUMN user_agent');
plan = await getMigrations(auth.options, { throwOnUnsafe: false });
check(
  'schema test: a missing column is reported',
  plan.toBeAdded.some((t) => t.table === 'sessions'),
);
await sql.unsafe('ALTER TABLE ub_auth.sessions ADD COLUMN user_agent text');
await sql.unsafe('ALTER TABLE ub_auth.users ADD COLUMN phone text NOT NULL');
plan = await getMigrations(auth.options, { throwOnUnsafe: false });
note(
  `an extra NOT NULL column of ours: unsafeChanges = ${JSON.stringify((plan as { unsafeChanges?: unknown }).unsafeChanges ?? null)}`,
);
await sql.unsafe('ALTER TABLE ub_auth.users DROP COLUMN phone');

// ---- 2. Signup, ids, password hash ------------------------------------------------------------------------------
const email = `spike-${Date.now()}@example.com`;
const signup = await auth.api.signUpEmail({ body: { email, password: 'correct-horse-battery', name: '' } });
check('signup with an empty name', !!signup.user);
check('the user id is a uuid', /^[0-9a-f-]{36}$/.test(signup.user.id), signup.user.id);
const [row] =
  await sql`SELECT u.id, a.provider_id, a.account_id, a.password FROM ub_auth.users u JOIN ub_auth.accounts a ON a.user_id = u.id WHERE u.email = ${email}`;
check(
  'the password is in ub_auth.accounts (credential)',
  row?.provider_id === 'credential',
  `${row?.provider_id}, hash ${String(row?.password).slice(0, 12)}…`,
);
check(
  'verification email sent on signup',
  sent.some((m) => m.kind === 'verification' && m.to === email),
  sent.at(-1)?.url,
);
try {
  await auth.api.signUpEmail({ body: { email, password: 'another-password-1', name: '' } });
  check('signup twice is refused', false);
} catch (e) {
  check('signup twice is refused', e instanceof APIError, `${(e as APIError).status} ${(e as APIError).body?.code}`);
}

// ---- 3. Sessions: cookie and bearer; the token at rest -----------------------------------------------------------
const login = await auth.api.signInEmail({ body: { email, password: 'correct-horse-battery' }, returnHeaders: true });
const setCookie = login.headers.get('set-cookie') ?? '';
const bearerToken = login.headers.get('set-auth-token') ?? '';
check('login sets a session cookie', setCookie.includes('session_token'), setCookie.split(';')[0]);
check('the bearer plugin gives a token', bearerToken.length > 0);
const cookie = setCookie.split(';')[0]!;
const byCookie = await auth.api.getSession({ headers: new Headers({ cookie }) });
check('getSession by cookie', byCookie?.user.email === email);
const byBearer = await auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${bearerToken}` }) });
check('getSession by bearer', byBearer?.user.email === email);
const [stored] = await sql`SELECT token FROM ub_auth.sessions WHERE token = ${login.response.token}`;
note(`session token stored as given to the client: ${stored ? 'yes (plain)' : 'no (hashed)'}`);
note(`cookie attributes: ${setCookie.split(';').slice(1).join(';').trim()}`);
try {
  await auth.api.signInEmail({ body: { email, password: 'wrong-password' } });
  check('wrong password refused', false);
} catch (e) {
  check('wrong password refused', e instanceof APIError, `${(e as APIError).status} ${(e as APIError).body?.code}`);
}

// ---- 4. Hono: our routes first, Better Auth's handler after; our endpoints on top of auth.api ----------------------
const app = new Hono();
app.post('/auth/login', async (c) => {
  const { email, password } = await c.req.json();
  try {
    const result = await auth.api.signInEmail({
      body: { email, password },
      headers: c.req.raw.headers,
      returnHeaders: true,
    });
    const user = { id: result.response.user.id, email: result.response.user.email };
    for (const value of result.headers.getSetCookie()) c.header('set-cookie', value, { append: true });
    return c.json({ user, token: result.response.token });
  } catch (e) {
    if (e instanceof APIError && e.status === 'UNAUTHORIZED') {
      return c.json({ error: 'invalid_credentials', message: 'Wrong email or password' }, 401);
    }
    throw e;
  }
});
app.post('/auth/verify-email', async (c) => {
  const { token } = await c.req.json();
  try {
    await auth.api.verifyEmail({ query: { token } });
    return c.json({ verified: true });
  } catch (e) {
    return c.json({ error: 'invalid_token', message: String((e as APIError).body?.code) }, 400);
  }
});
app.on(['GET', 'POST'], '/auth/*', (c) => auth.handler(c.req.raw));

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(`http://localhost:10101${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://localhost:10100', ...headers },
    body: JSON.stringify(body),
  });
let res = await post('/auth/login', { email, password: 'correct-horse-battery' });
const ours = await res.json();
check(
  "our /auth/login answers today's shape",
  res.status === 200 && ours.user?.email === email && typeof ours.token === 'string',
  JSON.stringify(Object.keys(ours)),
);
check("our /auth/login sets Better Auth's cookie", (res.headers.get('set-cookie') ?? '').includes('session_token'));
res = await post('/auth/login', { email, password: 'nope-nope-nope' });
check("our /auth/login: today's 401 error", res.status === 401 && (await res.json()).error === 'invalid_credentials');
res = await post('/auth/sign-in/email', { email, password: 'correct-horse-battery' });
check("Better Auth's own path served behind ours", res.status === 200, String(res.status));
res = await app.request('http://localhost:10101/auth/get-session', {
  headers: { authorization: `Bearer ${bearerToken}` },
});
check("Better Auth's get-session with bearer", res.status === 200 && (await res.json())?.user?.email === email);

// ---- 5. Email links: our frontend's pages, our endpoints -----------------------------------------------------------
const verification = sent.find((m) => m.kind === 'verification' && m.to === email)!;
note(`Better Auth's verification url: ${verification.url}`);
res = await post('/auth/verify-email', { token: verification.token });
const [verified] = await sql`SELECT email_verified FROM ub_auth.users WHERE email = ${email}`;
check(
  'our /auth/verify-email with the token from the callback',
  res.status === 200 && verified?.email_verified === true,
  String(res.status),
);
res = await post('/auth/verify-email', { token: 'garbage' });
check('a bad token is refused', res.status === 400);

await auth.api.requestPasswordReset({ body: { email, redirectTo: 'http://localhost:10100/reset-password' } });
const reset = sent.find((m) => m.kind === 'password_reset')!;
check('password reset email with a token', !!reset?.token, reset?.url);
await auth.api.resetPassword({ body: { token: reset.token, newPassword: 'new-horse-battery' } });
const relogin = await auth.api.signInEmail({ body: { email, password: 'new-horse-battery' } });
check('reset then login with the new password', !!relogin.token);
const sessionsLeft =
  await sql`SELECT count(*)::int AS n FROM ub_auth.sessions s JOIN ub_auth.users u ON u.id = s.user_id WHERE u.email = ${email}`;
note(
  `sessions after reset + 1 login: ${sessionsLeft[0]!.n} (older sessions revoked on reset only with revokeSessionsOnPasswordReset)`,
);

// ---- 6. Rate limits in the database -----------------------------------------------------------------------------
for (let i = 0; i < 4; i++)
  await post('/auth/sign-in/email', { email, password: 'wrong' }, { 'x-forwarded-for': '203.0.113.9' });
const limits = await sql`SELECT key, count FROM ub_auth.rate_limits`;
check(
  'rate limits stored in ub_auth.rate_limits',
  limits.length > 0,
  limits.map((l) => `${l.key}=${l.count}`).join(', '),
);

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`);
await sql.end();
process.exit(failures === 0 ? 0 : 1);
