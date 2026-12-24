/**
 * Better Auth's plugins in a Unobase app (docs/auth/plugins.md): `auth({ plugins: [organization()] })`. Their tables, their
 * endpoints, their own client, and what they change on ours. On a real server and PostgreSQL. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';

import { auth, type AuthOptions } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';
import { APIError, createAuthEndpoint } from 'better-auth/api';
import { createAuthClient } from 'better-auth/client';
import { organizationClient } from 'better-auth/client/plugins';
import { organization, twoFactor, username } from 'better-auth/plugins';

import { Browser } from './browser.ts';
import { totp } from './totp.ts';

const PASSWORD = 'correct-horse-battery';
const APP = 'http://localhost:10100';

/** A plugin of the project's own: an endpoint with a parameter, and hooks on ours. */
const house = {
  id: 'house',
  endpoints: {
    greet: createAuthEndpoint('/house/:name/greet', { method: 'GET' }, async (ctx) =>
      ctx.json({ hello: ctx.params.name }),
    ),
    replace: createAuthEndpoint('/house/:name', { method: 'PUT' }, async (ctx) => ctx.json({ replaced: ctx.params.name })),
  },
  // As captcha: it stops a request to one of Better Auth's paths.
  onRequest: async (request: Request) =>
    new URL(request.url).pathname === '/auth/sign-in/email' && request.headers.get('x-robot')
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
      },
    },
  }),
};

const invitations: string[] = [];
const options: AuthOptions = {
  plugins: [
    organization({ sendInvitationEmail: async ({ id }) => void invitations.push(id) }),
    username(),
    house,
  ],
};
const settings = () => ({
  ...db.env(),
  'frontend.url': APP,
  'auth.two-factor.enabled': 'true',
  'auth.two-factor.issuer': 'localhost',
});
const features = (given: AuthOptions = options) => [auth(given), rpc()];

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
  await db.owner.unsafe(callback.replaceAll('${app_user}', db.env()['db.app-user']!));
  await db.owner.unsafe(`
    CREATE FUNCTION fn.my_organizations() RETURNS SETOF text LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
      SELECT o.name FROM ub.organizations o JOIN ub.members m ON m.organization_id = o.id WHERE m.user_id = ub.user_id()
    $$;
    REVOKE ALL ON FUNCTION fn.my_organizations() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION fn.my_organizations() TO ub_caller;`);
  server = await start({ env: settings(), features: features() });
  base = `http://localhost:${server.port}`;
});

after(async () => {
  await server?.close();
  await db?.stop();
});

/** As a page of the app: a browser says where a POST comes from. */
const FROM_APP = { Origin: APP };

async function newUser(): Promise<{ id: string; email: string; browser: Browser; token: string }> {
  const email = `user-${randomUUID()}@example.com`;
  const browser = new Browser(base);
  const { user, token } = await (await browser.post('/auth/signup', { email, password: PASSWORD })).json();
  await db.owner`UPDATE ub.users SET email_verified = true WHERE id = ${user.id}`;
  return { id: user.id, email, browser, token };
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
  test('an organization: made, joined by invitation, read in SQL', async () => {
    const [ada, bob] = [await newUser(), await newUser()];
    const made = await ada.browser.post('/auth/organization/create', { name: 'Acme', slug: `acme-${randomUUID()}` }, FROM_APP);
    assert.equal(made.status, 200, await made.clone().text());
    const { id } = await made.json();
    const invited = await ada.browser.post('/auth/organization/invite-member', {
      email: bob.email,
      role: 'member',
      organizationId: id,
    }, FROM_APP);
    assert.equal(invited.status, 200, await invited.clone().text());
    assert.equal((await bob.browser.post('/rpc/my_organizations', {})).status, 200);
    const accepted = await bob.browser.post('/auth/organization/accept-invitation', { invitationId: invitations.at(-1) }, FROM_APP);
    assert.equal(accepted.status, 200, await accepted.clone().text());
    assert.deepEqual(await (await bob.browser.post('/rpc/my_organizations', {})).json(), ['Acme']);
    const [row] = await db.owner`SELECT role FROM ub.members WHERE user_id = ${bob.id} AND organization_id = ${id}`;
    assert.equal(row!.role, 'member');
  });

  test('with a parameter, and any method; a path of no plugin stays closed', async () => {
    const { browser } = await newUser();
    assert.deepEqual(await (await browser.get('/auth/house/ada/greet')).json(), { hello: 'ada' });
    const replaced = await fetch(`${base}/auth/house/ada`, { method: 'PUT' });
    assert.deepEqual(await replaced.json(), { replaced: 'ada' });
    assert.equal((await fetch(`${base}/auth/house/ada/other`)).status, 401);
    assert.equal((await browser.get('/auth/house/ada/other')).status, 404);
    // Better Auth's own endpoints are ours to serve, in our way: one door.
    assert.equal((await browser.post('/auth/sign-in/email', { email: 'a@example.com', password: PASSWORD })).status, 404);
  });

  test('no session: Better Auth refuses; from another site too', async () => {
    assert.equal((await fetch(`${base}/auth/organization/list`)).status, 401);
    const { browser } = await newUser();
    const forged = await browser.post('/auth/organization/create', { name: 'X', slug: randomUUID() }, { Origin: 'https://evil.example' });
    assert.equal(forged.status, 403);
  });

  test("Better Auth's own client, for its plugins", async () => {
    const { token, id } = await newUser();
    const client = createAuthClient({
      baseURL: `${base}/auth`,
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

describe('what they change on ours', () => {
  test("a plugin's refusal is our error, not a 500", async () => {
    const answer = await new Browser(base).post('/auth/signup', { email: `banned-${randomUUID()}@example.com`, password: PASSWORD });
    assert.equal(answer.status, 403);
    assert.deepEqual(await answer.json(), { error: 'banned_user', message: 'You are banned' });
  });

  test('a plugin that guards the login guards ours (captcha)', async () => {
    const { email } = await newUser();
    const login = (headers: Record<string, string>) =>
      new Browser(base).post('/auth/login', { email, password: PASSWORD }, headers);
    const robot = await login({ 'x-robot': 'yes' });
    assert.equal(robot.status, 400);
    assert.deepEqual(await robot.json(), { error: 'robot', message: 'No robots' });
    assert.equal((await login({})).status, 200);
  });

  test("a username's login waits for the second step as ours does", async () => {
    const { id, token } = await newUser();
    const api = (path: string, body: unknown) =>
      fetch(`${base}${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const { secret } = (await (await api('/auth/two-factor/setup', { password: PASSWORD })).json()) as { secret: string };
    assert.equal((await api('/auth/two-factor/enable', { code: totp(secret) })).status, 200);
    await db.owner`DELETE FROM ub.verifications WHERE identifier LIKE 'totp-used:%'`;
    const name = `ada_${randomUUID().slice(0, 8)}`;
    await db.owner`UPDATE ub.users SET username = ${name} WHERE id = ${id}`;

    const browser = new Browser(base);
    const started = await browser.post('/auth/sign-in/username', { username: name, password: PASSWORD });
    assert.equal(started.status, 200, await started.clone().text());
    assert.equal((await started.json()).twoFactorRedirect, true);
    assert.equal((await browser.get('/auth/me')).status, 401);
    const verified = await browser.post('/auth/two-factor/verify', { code: totp(secret) });
    assert.equal(verified.status, 200, await verified.clone().text());
    assert.equal((await (await browser.get('/auth/me')).json()).id, id);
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
    assert.match(await refused({ plugins: [house, house] }), /house.*twice/s);
    assert.match(await refused({ plugin: [] }), /unknown option "plugin"/);
  });
});
