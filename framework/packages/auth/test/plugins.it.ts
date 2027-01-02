/**
 * Better Auth's plugins in a Unobase app (docs/auth/plugins.md): `auth({ plugins: [organization()] })`. Their tables, their
 * endpoints, their own client, and what they change on ours. On a real server and PostgreSQL. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';

import { apiKey } from '@better-auth/api-key';
import { auth, type AuthOptions } from '@unobase/auth';
import { realtime } from '@unobase/realtime';
import { rpc } from '@unobase/rpc';
import { type Database, openSocket, type RunningServer, start, startDatabase } from '@unobase/testing';
import { APIError, createAuthEndpoint, createAuthMiddleware, sessionMiddleware } from 'better-auth/api';
import { createAuthClient } from 'better-auth/client';
import { organizationClient } from 'better-auth/client/plugins';
import { admin, anonymous, organization, phoneNumber, twoFactor, username } from 'better-auth/plugins';

import { Browser, type TestResponse } from './browser.ts';
import { Device, emailsTo, enableTwoFactor } from './device.ts';
import { totp } from './totp.ts';

const PASSWORD = 'correct-horse-battery';
const APP = 'http://localhost:10100';

/** A plugin of the project's own: an endpoint with a parameter, and hooks on ours. */
const house = {
  id: 'house',
  endpoints: {
    caller: createAuthEndpoint('/house/caller', { method: 'GET', use: [sessionMiddleware] }, async (ctx) => {
      const [row] = await server.db.transaction((sql) => sql`SELECT ub.user_id() AS id`);
      return ctx.json({ session: ctx.context.session.user.id, caller: server.getCurrentUser()?.id, sql: row.id });
    }),
    greet: createAuthEndpoint('/house/:name/greet', { method: 'GET' }, async (ctx) =>
      ctx.json({ hello: ctx.params.name }),
    ),
    replace: createAuthEndpoint('/house/:name', { method: 'PUT' }, async (ctx) => ctx.json({ replaced: ctx.params.name })),
  },
  // What adds to the session (customSession is Unobase's own).
  hooks: {
    after: [
      {
        matcher: (ctx: { path?: string; request?: Request }) => ctx.path === '/get-session' && !!ctx.request,
        handler: createAuthMiddleware(async (ctx) => {
          const [row] = await server.db.transaction((sql) => sql`SELECT ub.user_id() AS id`);
          ctx.setHeader('x-house-caller', JSON.stringify({ caller: server.getCurrentUser()?.id ?? null, sql: row.id }));
        }),
      },
    ],
  },
  // As captcha: it stops a request to one of Better Auth's paths.
  onRequest: async (request: Request) =>
    new URL(request.url).pathname === '/api/auth/sign-in/email' && request.headers.get('x-robot')
      ? { response: Response.json({ code: 'ROBOT', message: 'No robots' }, { status: 400 }) }
      : undefined,
  // As admin with a banned user, or haveIBeenPwned: it refuses a session.
  init: () => ({
    options: {
      databaseHooks: {
        user: {
          create: {
            before: async (user: { email: string }) => {
              if (user.email.startsWith('banned')) {
                throw new APIError('FORBIDDEN', { code: 'BANNED_USER', message: 'You are banned' });
              }
            },
          },
        },
        // The second step of a sign-up fails: the user is made, not their password.
        account: {
          create: {
            before: async (_: object, ctx: { body?: { email?: string } } | null) => {
              if (ctx?.body?.email?.startsWith('halfway')) throw new APIError('BAD_REQUEST', { code: 'HALFWAY', message: 'No' });
            },
          },
        },
      },
    },
  }),
};

const invitations: string[] = [];
/** The last code sent to each phone. */
const texts = new Map<string, string>();
const options: AuthOptions = {
  plugins: [
    organization({ sendInvitationEmail: async ({ id }) => void invitations.push(id) }),
    username(),
    phoneNumber({ requireVerification: true, sendOTP: () => {}, sendPasswordResetOTP: ({ phoneNumber: to, code }) => void texts.set(to, code) }),
    anonymous(),
    apiKey({ enableSessionForAPIKeys: true }),
    house,
  ],
};
const settings = () => ({
  ...db.env(),
  'frontends.web.url': APP,
  'auth.two-factor.enabled': 'true',
  'auth.two-factor.issuer': 'localhost',
  'auth.two-factor.required-roles': 'auditor',
});
const features = (given: AuthOptions = options) => [auth(given), rpc(), realtime()];

let db: Database;
let server: RunningServer;
let base: string;
/** What the start without the tables said. */
let refusal: string;

before(async () => {
  db = await startDatabase();
  refusal = await start({ env: settings(), features: features() }).then(
    async (other) => (await other.close(), assert.fail('started without the tables')),
    (e: Error) => e.message,
  );
  // What the message says to put in a migration, then what runs after every migration (the rights).
  await db.owner.unsafe(refusal.slice(refusal.indexOf('\n\n')));
  const callback = readFileSync(new URL('../../core/sql/callbacks/afterMigrate.sql', import.meta.url), 'utf8');
  await db.owner.unsafe(callback.replaceAll('${ub:app_user}', db.env()['db.app-user']!));
  await db.owner.unsafe(`
    CREATE FUNCTION fn.my_organizations() RETURNS SETOF text LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
      SELECT o.name FROM ub.organizations o JOIN ub.members m ON m.organization_id = o.id WHERE m.user_id = ub.user_id()
    $$;
    REVOKE ALL ON FUNCTION fn.my_organizations() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION fn.my_organizations() TO ub_caller;`);
  server = await start({ env: settings(), features: features(), ownCodes: ['invalid_api_key', 'rate_limited'] });
  base = `http://localhost:${server.port}`;
});

after(async () => {
  await server?.close();
  await db?.stop();
});

async function newUser(): Promise<{ id: string; email: string; browser: Browser; token: string }> {
  const email = `user-${randomUUID()}@example.com`;
  const browser = new Browser(base, base, APP);
  const { id, token } = await browser.signUp(email, PASSWORD);
  await db.owner`UPDATE ub.users SET email_verified = true WHERE id = ${id}`;
  return { id, email, browser, token };
}

describe('the tables', () => {
  test('missing: no start, and the whole SQL to add in a migration, named as the framework names its own', async () => {
    assert.match(refusal, /db\/migrations/);
    for (const table of ['organizations', 'members', 'invitations']) {
      assert.match(refusal, new RegExp(`create table "ub"\\."${table}" \\(\\n`));
    }
    assert.match(refusal, /"organization_id" uuid not null references "ub"\."organizations" \("id"\) on delete cascade/);
    assert.match(refusal, /alter table "ub"\."sessions" add column "active_organization_id" text;/);
    assert.match(refusal, /alter table "ub"\."users" add column "username" text;/);
    assert.doesNotMatch(refusal, /create schema/i);
  });
});

describe('the endpoints', () => {
  test('a plugin sees the same caller in Better Auth, Unobase and SQL', async () => {
    const { browser, id, token } = await newUser();
    const path = '/api/auth/house/caller';
    const expected = { session: id, caller: id, sql: id };
    assert.deepEqual(await (await browser.get(path)).json(), expected);
    const bearer = await fetch(base + path, { headers: { Authorization: `Bearer ${token}` } });
    assert.deepEqual(await bearer.json(), expected);
    assert.equal((await fetch(base + path)).status, 401);
  });

  test("a plugin's hook that adds to the session knows whose it is", async () => {
    const { browser, id, token } = await newUser();
    const path = '/api/auth/get-session';
    const seen = (answer: { headers: Headers }) => JSON.parse(answer.headers.get('x-house-caller')!);
    assert.deepEqual(seen(await browser.get(path)), { caller: id, sql: id });
    assert.deepEqual(seen(await fetch(base + path, { headers: { Authorization: `Bearer ${token}` } })), { caller: id, sql: id });
    assert.deepEqual(seen(await fetch(base + path)), { caller: null, sql: null });
  });

  test('an organization: made, joined by invitation, read in SQL', async () => {
    const [ada, bob] = [await newUser(), await newUser()];
    const made = await ada.browser.post('/api/auth/organization/create', { name: 'Acme', slug: `acme-${randomUUID()}` });
    assert.equal(made.status, 200, await made.clone().text());
    const { id } = await made.json();
    const invited = await ada.browser.post('/api/auth/organization/invite-member', {
      email: bob.email,
      role: 'member',
      organizationId: id,
    });
    assert.equal(invited.status, 200, await invited.clone().text());
    assert.equal((await bob.browser.post('/api/rpc/my_organizations', {})).status, 200);
    const accepted = await bob.browser.post('/api/auth/organization/accept-invitation', { invitationId: invitations.at(-1) });
    assert.equal(accepted.status, 200, await accepted.clone().text());
    assert.deepEqual(await (await bob.browser.post('/api/rpc/my_organizations', {})).json(), ['Acme']);
    const [row] = await db.owner`SELECT role FROM ub.members WHERE user_id = ${bob.id} AND organization_id = ${id}`;
    assert.equal(row!.role, 'member');
  });

  test('with a parameter, and any method; a path of no plugin is not there', async () => {
    const { browser } = await newUser();
    assert.deepEqual(await (await browser.get('/api/auth/house/ada/greet')).json(), { hello: 'ada' });
    const replaced = await fetch(`${base}/api/auth/house/ada`, { method: 'PUT' });
    assert.deepEqual(await replaced.json(), { replaced: 'ada' });
    assert.equal((await browser.get('/api/auth/house/ada/other')).status, 404);
  });

  test('no session: Better Auth refuses; from another site too', async () => {
    assert.equal((await fetch(`${base}/api/auth/organization/list`)).status, 401);
    const { browser } = await newUser();
    const forged = await browser.post('/api/auth/organization/create', { name: 'X', slug: randomUUID() }, { Origin: 'https://evil.example' });
    assert.equal(forged.status, 403);
  });

  test("Better Auth's own client, for its plugins", async () => {
    const { token, id } = await newUser();
    const client = createAuthClient({
      baseURL: `${base}/api/auth`,
      plugins: [organizationClient()],
      fetchOptions: { auth: { type: 'Bearer', token } },
    });
    const session = await client.getSession();
    assert.equal(session.data?.user.id, id);
    const { data, error } = await client.organization.create({ name: 'Initech', slug: randomUUID() });
    assert.equal(error, null);
    assert.equal(data?.name, 'Initech');
    assert.deepEqual((await client.organization.list()).data?.map((o) => o.name), ['Initech']);
  });
});

describe('an API key', () => {
  const call = (path: string, key: string, method = 'POST') =>
    fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-api-key': key },
      ...(method === 'POST' && { body: '{}' }),
    }) as Promise<TestResponse>;
  async function withKey() {
    const user = await newUser();
    const made = await user.browser.post('/api/auth/api-key/create', { name: 'ci' });
    assert.equal(made.status, 200, await made.clone().text());
    const { id: keyId, key } = (await made.json()) as { id: string; key: string };
    return { ...user, keyId, key };
  }

  test('its user, in SQL functions as in Better Auth; each call counted once', async () => {
    const { browser, id, key, keyId } = await withKey();
    await browser.post('/api/auth/organization/create', { name: 'Keys', slug: `keys-${randomUUID()}` });
    const answer = await call('/api/rpc/my_organizations', key);
    assert.equal(answer.status, 200, await answer.clone().text());
    assert.deepEqual(await answer.json(), ['Keys']);
    assert.equal((await call('/api/auth/get-session', key, 'GET')).status, 200);
    const plugin = await call('/api/auth/house/caller', key, 'GET');
    assert.deepEqual(await plugin.json(), { session: id, caller: id, sql: id });
    const [row] = await db.owner`SELECT request_count FROM ub.apikeys WHERE id = ${keyId}`;
    assert.equal(row!['request_count'], 3);
  });

  test('refused: an error, not a visitor, on a public function too', async () => {
    const { key, keyId } = await withKey();
    for (const path of ['/api/rpc/my_organizations', '/api/rpc/hello']) {
      const answer = await call(path, 'x'.repeat(64));
      assert.deepEqual([answer.status, (await answer.json()).error], [401, 'invalid_api_key'], path);
    }
    await db.owner`UPDATE ub.apikeys SET rate_limit_max = 1 WHERE id = ${keyId}`;
    assert.equal((await call('/api/rpc/my_organizations', key)).status, 200);
    const tooMany = await call('/api/rpc/my_organizations', key);
    assert.deepEqual([tooMany.status, (await tooMany.json()).error], [429, 'rate_limited']);
  });

  test("a banned user's: nobody's", async () => {
    const { id, key } = await withKey();
    await db.owner`UPDATE ub.users SET banned = true WHERE id = ${id}`;
    assert.equal((await call('/api/rpc/my_organizations', key)).status, 401);
    await db.owner`UPDATE ub.users SET ban_expires = now() - interval '1 second' WHERE id = ${id}`;
    assert.equal((await call('/api/rpc/my_organizations', key)).status, 200);
  });

  test("a role that requires two-factor can't use one", async () => {
    const { id, key } = await withKey();
    await db.owner`UPDATE ub.users SET role = 'user,auditor' WHERE id = ${id}`;
    for (const [path, method] of [['/api/rpc/my_organizations', 'POST'], ['/api/auth/house/caller', 'GET']] as const) {
      const answer = await call(path, key, method);
      assert.deepEqual([answer.status, (await answer.json()).error], [403, 'two_factor_required'], path);
    }
  });

  test('no realtime: that needs a session', async () => {
    const { key } = await withKey();
    const socket = await openSocket(server.port, { token: key, headers: { 'x-api-key': key } });
    assert.equal(socket.ready.code, 'unauthorized');
    assert.equal((await socket.closed).code, 4401);
  });
});

describe('what they change on the other endpoints', () => {
  test('a sign-up that fails halfway leaves nothing', async () => {
    const email = `halfway-${randomUUID()}@example.com`;
    const answer = await new Browser(base, base, APP).post('/api/auth/sign-up/email', { email, password: PASSWORD, name: '' });
    assert.equal((await answer.json()).code, 'HALFWAY');
    assert.equal((await db.owner`SELECT 1 FROM ub.users WHERE email = ${email}`).length, 0);
  });

  test("a plugin's hook refuses", async () => {
    const answer = await new Browser(base, base, APP).post('/api/auth/sign-up/email', {
      email: `banned-${randomUUID()}@example.com`,
      password: PASSWORD,
      name: '',
    });
    assert.equal(answer.status, 403);
    assert.equal((await answer.json()).code, 'BANNED_USER');
  });

  test('a visitor of the anonymous plugin signs up: the user made for the visit is deleted, without an email to it', async () => {
    const browser = new Device(base, APP);
    assert.equal((await browser.post('/api/auth/sign-in/anonymous')).status, 200);
    const { user } = (await browser.auth.getSession()).data!;
    const signedUp = await browser.auth.signUp.email({ email: `user-${randomUUID()}@example.com`, password: PASSWORD, name: '' });
    assert.equal(signedUp.error, null);
    assert.equal((await db.owner`SELECT 1 FROM ub.users WHERE id = ${user.id}`).length, 0);
    assert.deepEqual(await emailsTo(db, user.email), []);
  });

  test('a plugin guards the login (captcha)', async () => {
    const { email } = await newUser();
    const login = (headers: Record<string, string>) =>
      new Browser(base, base, APP).post('/api/auth/sign-in/email', { email, password: PASSWORD }, headers);
    const robot = await login({ 'x-robot': 'yes' });
    assert.equal(robot.status, 400);
    assert.deepEqual(await robot.json(), { code: 'ROBOT', message: 'No robots' });
    assert.equal((await login({})).status, 200);
  });

  test("a username's login waits for the second step too", async () => {
    const { id, browser: page } = await newUser();
    const device = new Device(base, APP);
    for (const [cookie, value] of page.cookies) device.cookies.set(cookie, value);
    const { secret } = await enableTwoFactor(db, device, PASSWORD);
    const name = `ada_${randomUUID().slice(0, 8)}`;
    await db.owner`UPDATE ub.users SET username = ${name} WHERE id = ${id}`;

    const browser = new Browser(base, base, APP);
    const started = await browser.post('/api/auth/sign-in/username', { username: name, password: PASSWORD });
    assert.equal(started.status, 200, await started.clone().text());
    assert.equal((await started.json()).twoFactorRedirect, true);
    assert.equal(await browser.user(), null);
    const verified = await browser.post('/api/auth/two-factor/verify-totp', { code: totp(secret) });
    assert.equal(verified.status, 200, await verified.clone().text());
    assert.equal((await browser.user())?.id, id);
  });
});

describe('10 wrong passwords in a row lock the password, however the user is named', () => {
  let limited: RunningServer;
  before(async () => {
    const limits = Object.fromEntries(['login', 'signup', 'authorize', 'token', 'userinfo'].map((name) => [`auth.rate-limit.${name}`, '1000']));
    limited = await start({ env: { ...settings(), 'auth.rate-limit.enabled': 'true', ...limits }, features: features() });
  });
  after(() => limited?.close());

  const post = (path: string, body: object) =>
    fetch(`http://localhost:${limited.port}/api/auth${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: APP },
      body: JSON.stringify(body),
    });
  /** The status of a login, with the code of a refusal. */
  const logIn = async (by: 'email' | 'username' | 'phone-number', name: string, password = PASSWORD) => {
    const answer = await post(`/sign-in/${by}`, { [by === 'phone-number' ? 'phoneNumber' : by]: name, password });
    return answer.ok ? '200' : `${answer.status} ${((await answer.json()) as { code: string }).code}`;
  };
  const wrong = async (times: number, ...[by, name]: Parameters<typeof logIn>) => {
    for (let i = 1; i <= times; i++) assert.match(await logIn(by, name, `wrong-password-${i}`), /^401 INVALID_/, `${by} ${i}`);
  };
  const LOCKED = '429 ACCOUNT_TEMPORARILY_LOCKED';

  /** A user with the three names; the email not confirmed. */
  async function named({ phoneVerified = true } = {}) {
    const id = randomUUID().slice(0, 8);
    const user = { email: `${id}@example.com`, username: `ada_${id}`, phone: `+33${parseInt(id, 16)}` };
    assert.equal((await post('/sign-up/email', { email: user.email, password: PASSWORD, name: '' })).status, 200);
    await db.owner`
      UPDATE ub.users SET username = ${user.username}, phone_number = ${user.phone}, phone_number_verified = ${phoneVerified}
      WHERE email = ${user.email}`;
    return user;
  }

  test('one count for the email, the username, in any case, and the phone number', async () => {
    const [ada, bob] = [await named(), await named()];
    await wrong(4, 'email', ada.email);
    await wrong(2, 'username', ada.username);
    await wrong(1, 'username', ada.username.toUpperCase());
    await wrong(3, 'phone-number', ada.phone);
    assert.equal(await logIn('email', ada.email), LOCKED);
    assert.equal(await logIn('username', ada.username), LOCKED);
    assert.equal(await logIn('phone-number', ada.phone), LOCKED);
    assert.equal(await logIn('username', bob.username), '200');
  });

  test('a right password, by any of them, starts the count again', async () => {
    const ada = await named();
    await wrong(9, 'username', ada.username);
    assert.equal(await logIn('phone-number', ada.phone), '200');
    await wrong(9, 'email', ada.email);
    assert.equal(await logIn('username', ada.username.toUpperCase()), '200');
    await wrong(9, 'phone-number', ada.phone);
    assert.equal(await logIn('email', ada.email), '200');
  });

  test('a phone number to confirm is refused before its password is read: the count goes on', async () => {
    const ada = await named({ phoneVerified: false });
    await wrong(9, 'email', ada.email);
    assert.equal(await logIn('phone-number', ada.phone), '401 PHONE_NUMBER_NOT_VERIFIED');
    assert.equal(await logIn('email', ada.email), LOCKED);
  });

  test('a username or a number nobody has is locked the same', async () => {
    const nobody = `nobody_${randomUUID().slice(0, 8)}`;
    await wrong(5, 'username', nobody);
    await wrong(5, 'username', nobody.toUpperCase());
    assert.equal(await logIn('username', nobody), LOCKED);
    const phone = `+44${parseInt(randomUUID().slice(0, 8), 16)}`;
    await wrong(10, 'phone-number', phone);
    assert.equal(await logIn('phone-number', phone), LOCKED);
  });

  test("a password reset by phone ends the lock; it doesn't confirm the email, which it doesn't prove", async () => {
    const ada = await named();
    await wrong(10, 'username', ada.username);
    assert.equal((await post('/phone-number/request-password-reset', { phoneNumber: ada.phone })).status, 200);
    const newPassword = 'another-horse-battery';
    const reset = await post('/phone-number/reset-password', { phoneNumber: ada.phone, otp: texts.get(ada.phone), newPassword });
    assert.equal(reset.status, 200, await reset.clone().text());
    assert.equal(await logIn('username', ada.username, newPassword), '200');
    const [user] = await db.owner`SELECT email_verified FROM ub.users WHERE email = ${ada.email}`;
    assert.equal(user!['email_verified'], false);
  });
});

describe('what auth() refuses', () => {
  const problem = async (given: unknown) =>
    start({ env: settings(), features: features(given as AuthOptions) }).then(
      async (other) => (await other.close(), assert.fail('started')),
    );
  const refused = (given: unknown) => problem(given).then(() => '', (e: Error) => e.message);

  test('a plugin that a setting turns on, the same one twice, an unknown option', async () => {
    assert.match(await refused({ plugins: [twoFactor()] }), /two-factor.*auth\.two-factor\.enabled/s);
    assert.match(await refused({ plugins: [admin()] }), /admin.*always on/s);
    assert.match(await refused({ plugins: [house, house] }), /house.*twice/s);
    assert.match(await refused({ plugin: [] }), /unknown option "plugin"/);
  });
});
