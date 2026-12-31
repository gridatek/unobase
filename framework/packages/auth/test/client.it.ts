/**
 * `@unobase/client` and Better Auth's own client on one session (`client.authOptions`, docs/get-started/client.md): who
 * logs in with one is logged in for both, and the realtime connection follows. The rest of the client is tested on the
 * demo (projects/demo/e2e/tests/client). On a real server and PostgreSQL migrated by Flyway. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

// The compiled package, as apps have it (`build` first).
import { type ClientOptions, createClient } from '@unobase/client';
import { assertDocumented, type Database, type RunningServer, start, startDatabase } from '@unobase/testing';
import { createAuthClient } from 'better-auth/client';
import { anonymousClient, twoFactorClient } from 'better-auth/client/plugins';
import { anonymous } from 'better-auth/plugins';
import WebSocket, { type RawData } from 'ws';

import { realtime } from '../../realtime/src/index.ts';
import { rpc } from '../../rpc/src/index.ts';
import { auth } from '../src/index.ts';
import { Device, enableTwoFactor } from './device.ts';
import { totp } from './totp.ts';

const PASSWORD = 'correct-horse-battery';
const APP = 'http://localhost:10100';

let db: Database;
let server: RunningServer;
let base: string;

before(async () => {
  db = await startDatabase();
  await db.owner.unsafe(`
    ALTER TABLE ub.users ADD COLUMN is_anonymous boolean;
    CREATE FUNCTION fn.whoami() RETURNS uuid STABLE LANGUAGE sql AS $$ SELECT ub.user_id() $$;`);
  server = await start({
    env: { ...db.env(), 'auth.two-factor.enabled': 'true', 'auth.two-factor.issuer': 'localhost', 'auth.two-factor.required-roles': 'admin' },
    features: [auth({ plugins: [anonymous()] }), rpc(), realtime([{ name: 'room:*', authorize: () => true }])],
  });
  base = `http://localhost:${server.port}`;
});

after(async () => {
  await server?.close();
  await db?.stop();
});

const account = () => ({ email: `${randomUUID()}@example.com`, password: PASSWORD, name: '' });

/** The client in an app that keeps the cookies, as a browser does; the connections it opened, and what it sent there. */
function inBrowser(options: ClientOptions = {}, device = new Device(base, APP)) {
  const opened: string[] = [];
  const sent: string[] = [];
  /** Until when what it sends waits: a slow connection. */
  const slow: { until?: Promise<void> | undefined } = {};
  class Socket extends WebSocket {
    constructor(url: string) {
      const cookie = [...device.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
      super(url, { headers: { Cookie: cookie, Origin: APP } });
      opened.push(url);
    }
    override send(data: RawData | string): void {
      const message = JSON.parse(String(data));
      assertDocumented('RealtimeClientMessage', message);
      sent.push(message.type);
      if (slow.until) void slow.until.then(() => super.send(data));
      else super.send(data);
    }
  }
  const client = createClient({
    backendUrl: base,
    auth: 'cookie',
    fetch: (url, init) => device.fetch(String(url), init),
    WebSocket: Socket as unknown as ClientOptions['WebSocket'],
    ...options,
  });
  return { device, client, opened, sent, slow, authClient: createAuthClient({ ...client.authOptions, plugins: [twoFactorClient()] }) };
}

async function until(what: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !what(); i++) await sleep(50);
  assert.ok(what(), String(what));
}

test('a guest: a login as any other; signing up gives the new session, and leaving takes it back', async () => {
  const client = createClient({ backendUrl: base });
  const authClient = createAuthClient({ ...client.authOptions, plugins: [anonymousClient()] });
  const guests = async () => (await db.owner`SELECT id FROM ub.users WHERE is_anonymous`).map(({ id }) => id);

  await authClient.signIn.anonymous();
  const guest = await client.rpc('whoami');
  assert.deepEqual(await guests(), [guest]);
  // The guest's session goes with it: that is how Better Auth knows whose place it is.
  const { data } = await authClient.signUp.email(account());
  assert.equal(await client.rpc('whoami'), data!.user.id);
  assert.deepEqual(await guests(), []);

  await authClient.signOut();
  await authClient.signIn.anonymous();
  assert.ok(client.token);
  assert.equal((await authClient.deleteAnonymousUser()).error, null);
  assert.equal(client.token, null);
  assert.deepEqual(await guests(), []);
});

test("the app's own onSuccess, on a login or a logout: this client already knows", async (t) => {
  const client = createClient({ backendUrl: base });
  const authClient = createAuthClient(client.authOptions);
  const whoami = () => client.rpc('whoami').catch((e) => e.status);
  const seen: unknown[] = [];
  const options = { onSuccess: async () => void seen.push(await whoami()) };
  const ada = account();
  const { id } = (await authClient.signUp.email(ada, options)).data!.user;
  await authClient.signOut({ fetchOptions: options });
  await authClient.signIn.email({ email: ada.email, password: ada.password }, options);
  assert.deepEqual(seen, [id, 401, id]);

  // In a browser: a channel joined there is on the connection of the login, the only one.
  const page = inBrowser();
  t.after(() => page.client.realtime.close());
  let joined = 0;
  await page.authClient.signUp.email(account(), { onSuccess: () => void page.client.channel('room:lobby').onJoined(() => joined++) });
  await until(() => joined > 0);
  assert.deepEqual([joined, page.opened.length], [1, 1]);
});

test('token mode: a logout, while the answer that renews the session is on its way: it stays logged out', async () => {
  let release = () => {};
  const late = new Promise<void>((resolve) => (release = resolve));
  let renewed: string | null = null;
  const client = createClient({
    backendUrl: base,
    fetch: async (url, init) => {
      const response = await fetch(url, init);
      if (String(url).endsWith('/get-session')) {
        renewed = response.headers.get('set-auth-token');
        await late;
      }
      return response;
    },
  });
  const authClient = createAuthClient(client.authOptions);
  const { id } = (await authClient.signUp.email(account())).data!.user;
  await db.owner`UPDATE ub.sessions SET expires_at = expires_at - interval '2 days' WHERE user_id = ${id}`;
  const answer = authClient.getSession();
  await until(() => renewed !== null);
  await authClient.signOut();
  release();
  assert.equal((await answer).data!.user.id, id);
  assert.equal(client.token, null);
});

test('cookie mode takes no token: it would never be sent', () => {
  assert.throws(() => createClient({ backendUrl: base, auth: 'cookie', token: 'saved' }), /token.*auth: 'token'/);
  assert.equal(createClient({ backendUrl: base, auth: 'cookie', token: null }).token, null);
});

test('cancelled while an error arrives: an AbortError, as at any other moment', async () => {
  const leave = new AbortController();
  // An answer that begins, and never ends.
  const slow = createServer((_, response) => void response.writeHead(500, { 'Content-Type': 'application/json' }).write('{"error":')).listen(0);
  try {
    const client = createClient({
      backendUrl: `http://localhost:${(slow.address() as AddressInfo).port}`,
      fetch: async (input, init) => {
        const response = await fetch(input, init);
        setTimeout(() => leave.abort(), 20);
        return response;
      },
    });
    await assert.rejects(client.rpc('whoami', {}, { signal: leave.signal }), { name: 'AbortError' });
  } finally {
    slow.closeAllConnections();
    slow.close();
  }
});

test('token mode, the database away when the realtime connection logs in: it opens again by itself, and the channel is joined', async (t) => {
  const client = createClient({ backendUrl: base });
  t.after(() => client.realtime.close());
  await createAuthClient(client.authOptions).signUp.email(account());
  const log = t.mock.method(console, 'error', () => {});
  const channel = client.channel('room:lobby');
  const errors: string[] = [];
  channel.onError(({ code }) => errors.push(code));
  await db.owner`ALTER TABLE ub.sessions RENAME TO away`;
  try {
    await until(() => log.mock.callCount() > 0);
  } finally {
    await db.owner`ALTER TABLE ub.away RENAME TO sessions`;
  }
  await until(() => channel.joined);
  assert.deepEqual(errors, []);
});

test('cookie mode: no token kept; one realtime connection for the session, closed by the logout', async (t) => {
  const { client, authClient, opened, sent } = inBrowser();
  t.after(() => client.realtime.close());
  const { data } = await authClient.signUp.email(account());
  assert.equal(client.token, null);
  assert.equal(await client.rpc('whoami'), data!.user.id);
  const channel = client.channel('room:lobby');
  await until(() => channel.joined);

  // Its cookie is set again, for the same session: no new login.
  assert.equal((await authClient.updateUser({ name: 'Ada' })).error, null);
  await sleep(200);
  assert.deepEqual([channel.joined, opened.length], [true, 1]);

  // What it sends there is as the API's document says (Socket, above).
  const other = client.channel('room:other');
  await until(() => other.joined);
  channel.send('hello', { to: 'all' });
  channel.track({ name: 'Ada' });
  channel.untrack();
  other.leave();
  await until(() => sent.includes('leave'));
  assert.deepEqual([...new Set(sent)].sort(), ['auth', 'join', 'leave', 'send', 'track', 'untrack']);

  await authClient.signOut();
  assert.equal(client.realtime.connected, false);
  await assert.rejects(client.rpc('whoami'), { status: 401 });
});

describe("cookie mode: the browser's one cookie changes in another tab", () => {
  type Tab = ReturnType<typeof inBrowser>;
  const tabs: Tab[] = [];
  const open = (device?: Device, options?: ClientOptions): Tab => {
    const tab = inBrowser(options, device);
    tabs.push(tab);
    return tab;
  };
  afterEach(() => {
    for (const tab of tabs.splice(0)) tab.client.realtime.close();
  });
  const signUp = async (tab: Tab) => (await tab.authClient.signUp.email(account())).data!.user.id;
  const read = async (tab: Tab) => (await tab.authClient.getSession()).data?.user.id ?? null;
  /** The app joins the channel and shows itself: as whom, for the backend. */
  const join = (tab: Tab) => {
    const channel = tab.client.channel('room:lobby');
    const errors: string[] = [];
    channel.onJoined(() => channel.track());
    channel.onError(({ code }) => errors.push(code));
    return { channel, errors, as: (user: string) => until(() => channel.members.some((member) => member.me && member.user === user)) };
  };

  test('another user: once the app has read the session, its channels are theirs, opened before it or after', async () => {
    const listener = open();
    await signUp(listener);
    const heard: (string | null)[] = [];
    const { channel: ear } = join(listener);
    ear.on('hello', (_payload, { from }) => heard.push(from));

    for (const readBefore of [true, false]) {
      const first = open();
      const ada = await signUp(first);
      const page = open(first.device);
      let loggedOut = 0;
      page.client.onLoggedOut(() => loggedOut++);
      if (readBefore) assert.equal(await read(page), ada);
      const { channel, as } = join(page);
      await as(ada);

      const bob = await signUp(open(first.device));
      for (const _ of ['first', 'again']) assert.equal(await read(page), bob);
      await as(bob);
      channel.send('hello');
      await until(() => heard.length > 0);
      // Told of the one it knew.
      assert.deepEqual([heard.splice(0), page.opened.length, loggedOut], [[bob], 2, readBefore ? 1 : 0]);
    }
  });

  test('the same user, logged in again: nobody is logged out', async () => {
    const page = open();
    const ada = account();
    const { id } = (await page.authClient.signUp.email(ada)).data!.user;
    let loggedOut = 0;
    page.client.onLoggedOut(() => loggedOut++);
    const { as } = join(page);
    await as(id);
    const again = await open(page.device).authClient.signIn.email({ email: ada.email, password: ada.password });
    assert.equal(again.data!.user.id, id);
    assert.equal(await read(page), id);
    await as(id);
    assert.equal(loggedOut, 0);
  });

  test('while the connection opens: the one it was opened for, or nobody, is not who the app reads', async () => {
    for (const before of ['ada', 'nobody']) {
      const first = open();
      if (before === 'ada') await signUp(first);
      const page = open(first.device);
      let release = () => {};
      page.slow.until = new Promise((resolve) => (release = resolve));
      const { as, errors } = join(page);
      await until(() => page.sent.includes('auth'));
      const bob = await signUp(open(first.device));
      assert.equal(await read(page), bob);
      page.slow.until = undefined;
      release();
      await as(bob);
      assert.deepEqual([page.opened.length, errors], [2, []], before);
    }
  });

  test('nobody anymore: the connection closes, and the app is told once, if it knew of the user', async () => {
    for (const readBefore of [true, false]) {
      const first = open();
      const ada = await signUp(first);
      const page = open(first.device);
      let loggedOut = 0;
      page.client.onLoggedOut(() => loggedOut++);
      if (readBefore) await read(page);
      const { channel, as } = join(page);
      await as(ada);
      page.device.cookies.clear();
      assert.equal(await read(page), null);
      assert.deepEqual([page.client.realtime.connected, channel.send('hello')], [false, false]);
      await assert.rejects(page.client.rpc('whoami'), { status: 401 });
      assert.equal(await read(page), null);
      assert.equal(loggedOut, readBefore ? 1 : 0);
    }
  });

  test("a visitor's channel, refused: joined once the app has read a login", async () => {
    const page = open();
    const { errors, as } = join(page);
    await until(() => errors.length > 0);
    assert.deepEqual([errors, await read(page)], [['unauthorized'], null]);
    const ada = await signUp(open(page.device));
    assert.equal(await read(page), ada);
    await as(ada);
  });

  test('the session read, cancelled while its answer arrives: nobody is logged out', async () => {
    const device = new Device(base, APP);
    let cancelled = 0;
    const page = open(device, {
      fetch: async (url, init) => {
        const response = await device.fetch(String(url), init);
        if (!String(url).endsWith('/get-session')) return response;
        cancelled++;
        const body = new ReadableStream({ start: (controller) => controller.error(new DOMException('Cancelled', 'AbortError')) });
        return new Response(body, { headers: { 'Content-Type': 'application/json' } });
      },
    });
    let loggedOut = 0;
    page.client.onLoggedOut(() => loggedOut++);
    const ada = await signUp(page);
    const { channel, as } = join(page);
    await as(ada);
    await page.authClient.getSession().catch(() => undefined);
    assert.deepEqual([cancelled, channel.joined, page.opened.length, loggedOut], [1, true, 1, 0]);
  });

  test('a login here, while the answer about nobody is on its way: it stays', async () => {
    const device = new Device(base, APP);
    let release = () => {};
    const late = new Promise<void>((resolve) => (release = resolve));
    const page = open(device, {
      fetch: async (url, init) => {
        const response = await device.fetch(String(url), init);
        if (String(url).endsWith('/get-session')) await late;
        return response;
      },
    });
    let loggedOut = 0;
    page.client.onLoggedOut(() => loggedOut++);
    const answer = read(page);
    await sleep(50);
    const ada = await signUp(page);
    const { channel, as } = join(page);
    await as(ada);
    release();
    assert.equal(await answer, null);
    await sleep(100);
    assert.deepEqual([channel.joined, page.opened.length, loggedOut], [true, 1, 0]);
  });
});

test('the second step passed on the same session: the connection refused until then opens, and stays open', async (t) => {
  const { device, client, authClient, opened } = inBrowser();
  t.after(() => client.realtime.close());
  const { data } = await authClient.signUp.email(account());
  const { secret } = await enableTwoFactor(db, device, PASSWORD);
  // As after a social login, or on a trusted device; and a role that requires it.
  await db.owner`UPDATE ub.sessions SET two_factor = false WHERE user_id = ${data!.user.id}`;
  await db.owner`SELECT ub.grant_role(${data!.user.id}, 'admin')`;

  const errors: string[] = [];
  const channel = client.channel('room:lobby');
  channel.onError((error) => errors.push(error.code));
  await until(() => errors.length > 0);
  await sleep(200);
  // None that says "logged out".
  assert.deepEqual([errors, client.realtime.connected, opened.length], [['two_factor_required'], false, 1]);

  for (const time of ['first', 'again']) {
    await db.owner`DELETE FROM ub.verifications WHERE identifier LIKE 'totp-used:%'`;
    assert.equal((await authClient.twoFactor.verifyTotp({ code: totp(secret) })).error, null);
    await until(() => channel.joined);
    await sleep(200);
    assert.deepEqual([channel.joined, opened.length], [true, 2], time);
  }
});
