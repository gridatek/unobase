/**
 * `@unobase/client` and Better Auth's own client on one session (`client.authOptions`, docs/get-started/client.md): who
 * logs in with one is logged in for both, and the realtime connection follows. The rest of the client is tested on the
 * demo (projects/demo/e2e/tests/client). On a real server and PostgreSQL migrated by Flyway. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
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
      super.send(data);
    }
  }
  const client = createClient({
    backendUrl: base,
    auth: 'cookie',
    fetch: (url, init) => device.fetch(String(url), init),
    WebSocket: Socket as unknown as ClientOptions['WebSocket'],
    ...options,
  });
  return { device, client, opened, sent, authClient: createAuthClient({ ...client.authOptions, plugins: [twoFactorClient()] }) };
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

test('cookie mode: another user logged in in another tab: once the app has read the session, its channels are theirs', async (t) => {
  const tab = inBrowser();
  t.after(() => tab.client.realtime.close());
  const ada = (await tab.authClient.signUp.email(account())).data!.user.id;
  const channel = tab.client.channel('room:lobby');
  channel.onJoined(() => channel.track());
  const there = () => channel.members.map(({ user }) => user);
  await until(() => there().includes(ada));

  const bob = (await inBrowser({}, tab.device).authClient.signUp.email(account())).data!.user.id;
  // As `useSession()` does when the tab is looked at again.
  for (const _ of ['first', 'again']) assert.equal((await tab.authClient.getSession()).data!.user.id, bob);
  await until(() => there().includes(bob));
  assert.deepEqual([there(), tab.opened.length], [[bob], 2]);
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
