/**
 * Live channels over WebSocket (docs/features/realtime.md, step 3) on real servers, PostgreSQL migrated by Flyway with the
 * demo's db/ folder: login (token message, cookie from the same origin), join and its authorization, broadcast to the
 * others in the channel (not the sender), relay between two instances, errors, logout, presence. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import WebSocket from 'ws';

import { auth } from '@unobase/auth';
import { ApiError } from '@unobase/core';
import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { realtime, type RealtimeOptions } from '../src/index.ts';

const PASSWORD = 'correct-horse-battery';

let database: Database;
let server: RunningServer;
let other: RunningServer;

before(async () => {
  database = await startDatabase();
  server = await start({ env: database.env() });
  other = await start({ env: database.env() });
});

after(async () => {
  for (const socket of sockets) socket.close();
  await server?.close();
  await other?.close();
  await database?.stop();
});

interface User {
  id: string;
  token: string;
  /** The session's cookie, as the backend set it. */
  cookie: string;
}

async function signup(): Promise<User> {
  const response = await fetch(`http://localhost:${server.port}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `user-${randomUUID()}@example.com`, password: PASSWORD, name: '' }),
  });
  assert.equal(response.status, 200);
  const { user } = (await response.json()) as { user: { id: string } };
  return { id: user.id, token: response.headers.get('set-auth-token')!, cookie: response.headers.get('set-cookie')!.split(';')[0]! };
}

const sockets: Socket[] = [];

/** A WebSocket with a queue of received messages. */
class Socket {
  readonly ws: WebSocket;
  readonly #messages: any[] = [];
  readonly #waiting: ((message: any) => void)[] = [];
  closed: Promise<{ code: number; reason: string }>;
  /** `ready.connection`: the presence key. */
  key = '';
  /** The presence members of the last channel joined. */
  members: any[] = [];

  constructor(on: RunningServer, headers: Record<string, string> = {}) {
    this.ws = new WebSocket(`ws://localhost:${on.port}/api/realtime/socket`, { headers });
    this.ws.on('message', (data) => {
      const message = JSON.parse(data.toString());
      const waiter = this.#waiting.shift();
      if (waiter) waiter(message);
      else this.#messages.push(message);
    });
    this.closed = new Promise((resolve) =>
      this.ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() })),
    );
    sockets.push(this);
  }

  opened(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState === WebSocket.OPEN) resolve();
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
  }

  send(message: object): void {
    this.ws.send(JSON.stringify(message));
  }

  next(timeoutMs = 5000): Promise<any> {
    const queued = this.#messages.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting.splice(this.#waiting.indexOf(waiter), 1);
        reject(new Error('timeout waiting for a message'));
      }, timeoutMs);
      const waiter = (message: any) => {
        clearTimeout(timer);
        resolve(message);
      };
      this.#waiting.push(waiter);
    });
  }

  async quiet(ms = 700): Promise<void> {
    const message = await this.next(ms).catch(() => 'quiet');
    assert.equal(message, 'quiet', `unexpected message: ${JSON.stringify(message)}`);
  }

  close(): void {
    this.ws.close();
  }
}

/** A socket logged in with an auth message, that joined the channels. */
async function connect(user: User, channels: string[] = [], on: RunningServer = server): Promise<Socket> {
  const socket = new Socket(on);
  await socket.opened();
  socket.send({ type: 'auth', token: user.token });
  const ready = await socket.next();
  assert.equal(ready.type, 'ready');
  assert.equal(ready.user.id, user.id);
  socket.key = ready.connection;
  for (const channel of channels) {
    socket.send({ type: 'join', channel });
    const joined = await socket.next();
    assert.equal(joined.type, 'joined');
    assert.equal(joined.channel, channel);
    socket.members = joined.presence;
  }
  return socket;
}

test('broadcasts reach the others in the channel, not the sender', async () => {
  const alice = await signup();
  const bob = await signup();
  const a = await connect(alice, ['room:lobby']);
  const b = await connect(bob, ['room:lobby']);

  a.send({ type: 'broadcast', channel: 'room:lobby', event: 'message', payload: { text: 'hi' } });
  assert.deepEqual(await b.next(), {
    type: 'broadcast',
    channel: 'room:lobby',
    event: 'message',
    payload: { text: 'hi' },
    from: alice.id,
  });
  await a.quiet();
});

test('a broadcast through one instance reaches the connections of another', async () => {
  const alice = await signup();
  const bob = await signup();
  const a = await connect(alice, ['room:lobby'], server);
  const b = await connect(bob, ['room:lobby'], other);
  a.send({ type: 'broadcast', channel: 'room:lobby', event: 'typing', payload: { on: true } });
  const message = await b.next();
  assert.equal(message.event, 'typing');
  assert.equal(message.from, alice.id);
});

test("the user channel: all of a user's connections, and only theirs", async () => {
  const alice = await signup();
  const bob = await signup();
  const tab1 = await connect(alice, ['user']);
  const tab2 = await connect(alice, ['user'], other);
  const bobs = await connect(bob, ['user']);

  tab1.send({ type: 'broadcast', channel: 'user', event: 'theme', payload: 'dark' });
  assert.deepEqual(await tab2.next(), {
    type: 'broadcast',
    channel: 'user',
    event: 'theme',
    payload: 'dark',
    from: alice.id,
  });
  await bobs.quiet();
});

test('joining runs ub.realtime_authorize; refused channels are errors, the socket stays open', async () => {
  const alice = await signup();
  const bob = await signup();
  const project = (await (
    await fetch(`http://localhost:${server.port}/api/rpc/create_project`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alice.token}` },
      body: JSON.stringify({ project_name: 'Private' }),
    })
  ).json()) as { id: string };

  const b = await connect(bob);
  for (const channel of [`project:${project.id}`, `user:${alice.id}`, 'room:general']) {
    b.send({ type: 'join', channel, ref: 'r1' });
    assert.deepEqual(await b.next(), {
      type: 'error',
      code: 'channel_forbidden',
      message: 'Not allowed to join this channel',
      channel,
      ref: 'r1',
    });
  }
  const a = await connect(alice, [`project:${project.id}`]);
  a.send({ type: 'leave', channel: `project:${project.id}` });
  assert.deepEqual(await a.next(), { type: 'left', channel: `project:${project.id}` });
});

/** Joins a channel, and asks for its events: `['joined', 200]`, or the error of each. */
async function tries(user: User, channel: string, on: RunningServer = server): Promise<unknown[]> {
  const socket = await connect(user, [], on);
  socket.send({ type: 'join', channel });
  const { type, code } = await socket.next();
  const events = await eventsOf(user, channel, on);
  if (!events.ok) return [code ?? type, events.status, ((await events.json()) as { error: string }).error];
  await events.body!.cancel();
  return [code ?? type, events.status];
}

function eventsOf(user: User, channel: string, on: RunningServer): Promise<Response> {
  return fetch(`http://localhost:${on.port}/api/realtime/events?channels=${channel}`, {
    headers: { Authorization: `Bearer ${user.token}` },
  });
}

const FORBIDDEN = ['channel_forbidden', 403, 'channel_forbidden'];
const FAILED = ['internal_error', 500, 'internal_error'];

/** Another ub.realtime_authorize while `work` runs. */
async function withSqlRule(body: string, work: () => Promise<void>): Promise<void> {
  const [{ def }] = await database.owner`SELECT pg_get_functiondef('ub.realtime_authorize(text)'::regprocedure) AS def`;
  try {
    // One transaction: the owner's pool has 2 connections, and the setting must hold for this function, and only for it.
    await database.owner.begin(async (sql) => {
      await sql.unsafe('SET LOCAL check_function_bodies = off');
      await sql.unsafe(`CREATE OR REPLACE FUNCTION ub.realtime_authorize(channel text) RETURNS boolean STABLE ${body}`);
    });
    await work();
  } finally {
    await database.owner.unsafe(def as string);
  }
}

test("ub.realtime_authorize fails: an error, not a refusal; without it, a refusal", async () => {
  const alice = await signup();
  // A function it calls doesn't exist (a typo): 42883, like a missing hook.
  await withSqlRule(`LANGUAGE sql AS $$ SELECT ub.has_rolle('agent') $$`, async () => {
    assert.deepEqual(await tries(alice, 'room:lobby'), FAILED);
    await database.owner`ALTER FUNCTION ub.realtime_authorize(text) RENAME TO realtime_authorize_away`;
    assert.deepEqual(await tries(alice, 'room:lobby'), FORBIDDEN);
    await database.owner`ALTER FUNCTION ub.realtime_authorize_away(text) RENAME TO realtime_authorize`;
  });
  // A table it may not read: the same code as a refusal, 42501, but its own mistake.
  await withSqlRule('LANGUAGE sql AS $$ SELECT EXISTS (SELECT 1 FROM ub.sessions) $$', async () => {
    assert.equal((await tries(alice, 'room:lobby'))[0], 'internal_error');
  });
});

/** A backend with its rules in Node, on the same database. */
async function withRules(
  rules: RealtimeOptions,
  work: (on: RunningServer) => Promise<void>,
  settings: Record<string, string> = {},
): Promise<void> {
  const on = await start({ env: { ...database.env(), ...settings }, features: [auth(), realtime(rules)] });
  try {
    await work(on);
  } finally {
    await on.close();
  }
}

test('authorize in Node: who may join and get the events, asked as the user, in place of the SQL function', async () => {
  const alice = await signup();
  const asked: unknown[] = [];
  const authorize: RealtimeOptions['authorize'] = async (channel, ub) => {
    const [row] = await ub.db.transaction((sql) => sql`SELECT ub.user_id() AS sql, current_setting('role') AS role`);
    asked.push({ channel, node: ub.getCurrentUserOrThrow().id, ...row });
    return channel === 'room:node';
  };
  await withRules({ authorize }, async (on) => {
    assert.deepEqual(await tries(alice, 'room:node', on), ['joined', 200]);
    // The demo's SQL function allows this one.
    assert.deepEqual(await tries(alice, 'room:lobby', on), FORBIDDEN);
    const as = { node: alice.id, sql: alice.id, role: 'ub_caller' };
    assert.deepEqual(asked, ['room:node', 'room:node', 'room:lobby', 'room:lobby'].map((channel) => ({ channel, ...as })));

    // The user's own channel, and another's: not the rule's to decide.
    asked.length = 0;
    assert.deepEqual(await tries(alice, 'user', on), ['joined', 200]);
    assert.deepEqual(await tries(alice, `user:${alice.id}`, on), FORBIDDEN);
    assert.deepEqual(asked, []);
  });
});

test('authorize in Node: only true lets in', async () => {
  const alice = await signup();
  let answer: unknown;
  await withRules({ authorize: async () => answer as boolean }, async (on) => {
    // The rows of a query, for one: an empty array would be true too.
    for (answer of [undefined, null, 'yes', 1, [], [{ ok: true }], false]) {
      assert.deepEqual(await tries(alice, 'room:node', on), FORBIDDEN, JSON.stringify(answer));
    }
    answer = true;
    assert.deepEqual(await tries(alice, 'room:node', on), ['joined', 200]);
  });
});

test('a rule that asks for a role: given, it counts at once; taken away, the channel is closed at the next check', async () => {
  const check = async (on: RunningServer) => {
    const alice = await signup();
    const a = await connect(alice, [], on);
    const join = async () => {
      a.send({ type: 'join', channel: 'agents' });
      return a.next();
    };
    // `…OrThrow` refuses: it isn't an error of the rule.
    assert.equal((await join()).code, 'channel_forbidden');
    assert.deepEqual(await tries(alice, 'agents', on), FORBIDDEN);

    await database.owner`SELECT ub.grant_role(${alice.id}, 'agent')`;
    assert.equal((await join()).type, 'joined');
    const events = await eventsOf(alice, 'agents', on);
    assert.equal(events.status, 200);

    await database.owner`SELECT ub.revoke_role(${alice.id}, 'agent')`;
    await on.live.recheckAll();
    on.realtime.recheckAll();
    const { code, message } = await a.next();
    assert.deepEqual([code, message], ['channel_forbidden', 'No longer allowed in this channel']);
    await events.text(); // it ends
  };
  await withRules({ authorize: (_channel, ub) => ub.hasRole('agent') }, check);
  await withRules({
    authorize: (_channel, ub) => {
      ub.hasRoleOrThrow('agent');
      return true;
    },
  }, check);
  await withSqlRule(`LANGUAGE plpgsql AS $$ BEGIN PERFORM ub.has_role_or_throw('agent'); RETURN true; END $$`, () => check(server));
});

test('a rule in Node that fails, or never ends: an error, not a refusal; the socket goes on', async () => {
  const alice = await signup();
  const authorize = (channel: string) => {
    if (channel === 'room:broken') throw new TypeError('a mistake in the rule');
    return channel === 'room:endless' ? new Promise<boolean>(() => {}) : true;
  };
  await withRules({ authorize }, async (on) => {
    assert.deepEqual(await tries(alice, 'room:broken', on), FAILED);
    const a = await connect(alice, [], on);
    a.send({ type: 'join', channel: 'room:endless' });
    assert.equal((await a.next()).code, 'internal_error');
    a.send({ type: 'join', channel: 'room:fine' });
    assert.equal((await a.next()).type, 'joined');
  }, { 'backend.function-timeout-seconds': '1' });
});

test('ub.broadcast: to everyone in the channel, on every instance, once each, and nobody else; nothing is stored', async () => {
  await allowRooms();
  const channel = room();
  const alice = await signup();
  const a = await connect(alice, [channel]);
  const b = await connect(await signup(), [channel], other);
  const outside = await connect(await signup(), [room()], other);

  // From anywhere: nobody is calling here (a game's clock).
  await server.broadcast(channel, 'tick', { n: 1 });
  // In SQL. The same twice in a transaction: two messages, where PostgreSQL would keep one notification.
  await database.owner.begin(async (sql) => {
    for (let i = 0; i < 2; i++) await sql`SELECT ub.broadcast(${channel}, 'tick', '{"n": 2}')`;
  });
  // Undone with its transaction.
  const undone = server.db.asSystem(async () => {
    await server.broadcast(channel, 'tick', { n: 3 });
    throw new Error('undone');
  });
  await assert.rejects(undone, /undone/);
  await server.db.asSystem(() => server.broadcast(channel, 'tick'));
  for (const socket of [a, b]) {
    for (const payload of [{ n: 1 }, { n: 2 }, { n: 2 }, {}]) {
      assert.deepEqual(await socket.next(), { type: 'broadcast', channel, event: 'tick', payload, from: null });
    }
    await socket.quiet(200);
  }
  await outside.quiet(200);
  const [stored] = await database.owner`SELECT count(*)::int AS n FROM ub.events WHERE channel = ${channel}`;
  assert.equal(stored!.n, 0);

  // A user's own devices.
  const mine = await connect(alice, ['user'], other);
  await server.broadcast(`user:${alice.id}`, 'hello');
  assert.deepEqual(await mine.next(), { type: 'broadcast', channel: 'user', event: 'hello', payload: {}, from: null });
});

test('onMessage: what a page sends goes to the project, as the user, and the room gets what it broadcasts', async () => {
  const alice = await signup();
  const channel = 'room:game';
  const seen: unknown[] = [];
  const onMessage: RealtimeOptions['onMessage'] = async (on, event, payload, ub) => {
    const player = ub.getCurrentUserOrThrow().id;
    const [row] = await ub.db.transaction((sql) => sql`SELECT ub.user_id() AS sql`);
    seen.push({ on, event, payload, player, ...row });
    const { x } = payload as { x: number };
    if (x > 100) throw ApiError.badRequest('too_far', 'One step at a time');
    await ub.broadcast(on, 'moved', { player, x });
  };
  await withRules({ authorize: () => true, onMessage }, async (on) => {
    const a = await connect(alice, [channel, 'user'], on);
    const b = await connect(await signup(), [channel], on);
    const moved = (x: number) => ({ type: 'broadcast', channel, event: 'moved', payload: { player: alice.id, x }, from: null });
    const move = (payload: object, ref?: string) => a.send({ type: 'broadcast', channel, event: 'move', payload, ref });

    move({ x: 1, points: 1000 });
    assert.deepEqual(await a.next(), moved(1));
    assert.deepEqual(await b.next(), moved(1));
    assert.deepEqual(seen, [{ on: channel, event: 'move', payload: { x: 1, points: 1000 }, player: alice.id, sql: alice.id }]);

    // Refused: only the player who sent it is told, and why.
    move({ x: 1000 }, 'r1');
    assert.deepEqual(await a.next(), { type: 'error', code: 'too_far', message: 'One step at a time', channel, ref: 'r1' });
    // One player's messages keep their order.
    for (let x = 2; x <= 15; x++) move({ x });
    for (let x = 2; x <= 15; x++) assert.deepEqual(await b.next(), moved(x));

    // Between a user's own devices: directly, as who may join it isn't asked either.
    const phone = await connect(alice, ['user'], on);
    seen.length = 0;
    phone.send({ type: 'broadcast', channel: 'user', event: 'theme', payload: 'dark' });
    let message = await a.next();
    while (message.event === 'moved') message = await a.next();
    assert.deepEqual([message.event, message.from, seen], ['theme', alice.id, []]);
  });
});

test("onMessage: its errors are a route's, for the sender; the socket goes on", async () => {
  const onMessage: RealtimeOptions['onMessage'] = async (channel, event, _payload, ub) => {
    if (event === 'role') ub.hasRoleOrThrow('admin');
    if (event === 'raise') await ub.db.transaction((sql) => sql.unsafe(`DO $$ BEGIN RAISE EXCEPTION 'Sold out'; END $$`));
    if (event === 'mistake') throw new TypeError('a mistake in the code');
    if (event === 'endless') await new Promise(() => {});
    await ub.broadcast(channel, event);
  };
  await withRules({ authorize: () => true, onMessage }, async (on) => {
    const a = await connect(await signup(), ['room:game'], on);
    const answer = async (event: string) => {
      a.send({ type: 'broadcast', channel: 'room:game', event });
      const { code, message, type } = await a.next();
      return code ? [code, message] : type;
    };
    assert.deepEqual(await answer('role'), ['forbidden', 'This needs the admin role']);
    assert.deepEqual(await answer('raise'), ['function_error', 'Sold out']);
    assert.equal((await answer('mistake'))[0], 'internal_error');
    assert.equal((await answer('endless'))[0], 'internal_error');
    assert.equal(await answer('fine'), 'broadcast');
  }, { 'backend.function-timeout-seconds': '1' });
});

test('ub.recheckChannel: whoever the rule refuses now is out at once, whatever their instance; the others stay', async () => {
  const [alice, bob] = [await signup(), await signup()];
  const channel = 'room:game';
  const players = new Set([alice.id, bob.id]);
  const asked: string[] = [];
  const authorize: RealtimeOptions['authorize'] = (_channel, ub) => {
    const { id } = ub.getCurrentUserOrThrow();
    asked.push(id);
    return players.has(id);
  };
  await withRules({ authorize }, async (on) => {
    const a = await connect(alice, [channel], on);
    const b = await connect(bob, [channel], on);
    const [alices, bobs] = [await eventsOf(alice, channel, on), await eventsOf(bob, channel, on)];
    const out = { type: 'error', code: 'channel_forbidden', message: 'No longer allowed in this channel', channel };

    // Asked through another instance, for this player only.
    asked.length = 0;
    players.delete(bob.id);
    await server.recheckChannel(channel, bob.id);
    assert.deepEqual(await b.next(), out);
    await bobs.text(); // it ends
    assert.deepEqual(asked, [bob.id, bob.id]);
    await server.broadcast(channel, 'next');
    assert.equal((await a.next()).event, 'next');
    await b.quiet(200);

    // For everyone, in SQL.
    players.clear();
    await database.owner`SELECT ub.recheck_channel(${channel})`;
    assert.deepEqual(await a.next(), out);
    await alices.text();
  });
});

test('an option realtime() does not know is refused: the channels would be closed, or open, without a word', () => {
  assert.throws(() => realtime({ authorise: () => true } as RealtimeOptions), /realtime: unknown option "authorise"/);
});

test('errors: not joined, invalid messages, names and payloads; the socket stays open', async () => {
  const alice = await signup();
  const a = await connect(alice);
  const cases: [object | string, string][] = [
    [{ type: 'broadcast', channel: 'room:lobby', event: 'x' }, 'not_joined'],
    [{ type: 'join', channel: 'bad channel' }, 'invalid_channel'],
    ['not json', 'invalid_message'],
    [{ no: 'type' }, 'invalid_message'],
    [{ type: 'dance' }, 'invalid_message'],
  ];
  for (const [message, code] of cases) {
    a.ws.send(typeof message === 'string' ? message : JSON.stringify(message));
    assert.equal((await a.next()).code, code, JSON.stringify(message));
  }
  a.send({ type: 'join', channel: 'room:lobby' });
  await a.next();
  a.send({ type: 'broadcast', channel: 'room:lobby', event: '1bad' });
  assert.equal((await a.next()).code, 'invalid_message');
  a.send({ type: 'broadcast', channel: 'room:lobby', event: 'big', payload: 'x'.repeat(5000) });
  assert.equal((await a.next()).code, 'payload_too_large');

  a.send({ type: 'ping' });
  assert.deepEqual(await a.next(), { type: 'pong' });
});

test('before login: only auth and ping; a bad token closes with 4401', async () => {
  const s = new Socket(server);
  await s.opened();
  s.send({ type: 'join', channel: 'user' });
  assert.equal((await s.next()).code, 'unauthorized');
  s.send({ type: 'ping' });
  assert.equal((await s.next()).type, 'pong');
  s.send({ type: 'auth', token: 'wrong' });
  assert.equal((await s.next()).code, 'unauthorized');
  assert.equal((await s.closed).code, 4401);
});

test('the session cookie logs in, from the app\'s own origins only', async () => {
  const alice = await signup();
  const same = new Socket(server, { Cookie: alice.cookie, Origin: `http://localhost:${server.port}` });
  await same.opened();
  assert.equal((await same.next()).type, 'ready');

  // frontend.url's page, whose host forwards /api under another Host.
  const forwarded = new Socket(server, { Cookie: alice.cookie, Origin: server.config.appUrl });
  await forwarded.opened();
  assert.equal((await forwarded.next()).type, 'ready');

  // Another site's page opening a socket to the backend: the cookie is ignored, it must log in itself.
  const foreign = new Socket(server, { Cookie: alice.cookie, Origin: 'https://evil.example' });
  await foreign.opened();
  foreign.send({ type: 'join', channel: 'user' });
  assert.equal((await foreign.next()).code, 'unauthorized');
});

test('logout closes the sockets of that session with 4401', async () => {
  const alice = await signup();
  const a = await connect(alice, ['user']);
  const response = await fetch(`http://localhost:${server.port}/api/auth/sign-out`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.token}` },
  });
  assert.equal(response.status, 200);
  assert.equal((await a.closed).code, 4401);
});

test('too many messages in a second are dropped with rate_limited', async () => {
  const alice = await signup();
  const a = await connect(alice);
  await new Promise((r) => setTimeout(r, 1100)); // a new one-second window: the auth message counted in the last
  for (let i = 0; i < 35; i++) a.send({ type: 'ping' });
  const answers = [];
  for (let i = 0; i < 35; i++) answers.push((await a.next()).type);
  assert.equal(answers.filter((t) => t === 'pong').length, 30);
  assert.equal(answers.filter((t) => t === 'error').length, 5);
});

test('other upgrade paths are refused', async () => {
  const ws = new WebSocket(`ws://localhost:${server.port}/api/rpc/hello`);
  const error = await new Promise<Error>((resolve) => ws.once('error', resolve));
  assert.match(error.message, /404/);
});

/** A channel of its own for a test: presence members of other tests don't mix in. */
function room(): string {
  return `room:test-${randomUUID()}`;
}

let roomsAllowed = false;

/** The demo allows room:lobby only: room:test-* too for these tests (added to its ub.realtime_authorize). */
async function allowRooms(): Promise<void> {
  if (roomsAllowed) return;
  const [{ def }] =
    await database.owner`SELECT pg_get_functiondef('ub.realtime_authorize(text)'::regprocedure) AS def`;
  const changed = (def as string).replace(
    /SELECT CASE/i,
    "SELECT CASE WHEN channel LIKE 'room:test-%' THEN ub.user_id() IS NOT NULL",
  );
  assert.notEqual(changed, def);
  await database.owner.unsafe(changed);
  roomsAllowed = true;
}

test('presence: track is announced to everyone in the channel (the tracker included); joining gets the members', async () => {
  await allowRooms();
  const channel = room();
  const alice = await signup();
  const bob = await signup();
  const a = await connect(alice, [channel]);
  assert.deepEqual(a.members, []);

  a.send({ type: 'track', channel, state: { name: 'Alice' } });
  const own = await a.next();
  assert.deepEqual(own, {
    type: 'presence',
    channel,
    joins: [{ key: a.key, user: alice.id, state: { name: 'Alice' } }],
    leaves: [],
  });

  // Joining later, through the other instance: the members come with joined.
  const b = await connect(bob, [channel], other);
  assert.deepEqual(b.members, [{ key: a.key, user: alice.id, state: { name: 'Alice' } }]);

  // A new state replaces the old one (same key), on both instances.
  a.send({ type: 'track', channel, state: { name: 'Alice', typing: true } });
  assert.deepEqual((await a.next()).joins, [{ key: a.key, user: alice.id, state: { name: 'Alice', typing: true } }]);
  assert.deepEqual((await b.next()).joins, [{ key: a.key, user: alice.id, state: { name: 'Alice', typing: true } }]);

  b.send({ type: 'track', channel });
  assert.deepEqual((await a.next()).joins, [{ key: b.key, user: bob.id, state: {} }]);
  assert.deepEqual((await b.next()).joins, [{ key: b.key, user: bob.id, state: {} }]);

  // untrack, leave and closing are announced as leaves.
  a.send({ type: 'untrack', channel });
  assert.deepEqual(await b.next(), { type: 'presence', channel, joins: [], leaves: [{ key: a.key, user: alice.id }] });
  assert.deepEqual((await a.next()).leaves, [{ key: a.key, user: alice.id }]);
  b.close();
  assert.deepEqual((await a.next()).leaves, [{ key: b.key, user: bob.id }]);

  const rows = await database.owner`SELECT count(*)::int AS n FROM ub.presence WHERE channel = ${channel}`;
  assert.equal(rows[0]!.n, 0);
});

test("presence: changes missed while the backend's LISTEN was away: the members again when it is back", async () => {
  await allowRooms();
  const channel = room();
  const alice = await signup();
  const bob = await signup();
  const a = await connect(alice, [channel]);
  const b = await connect(bob, [channel], other);
  a.send({ type: 'track', channel, state: { name: 'Alice' } });
  await a.next();
  await b.next();
  b.send({ type: 'track', channel });
  await a.next();

  // Bob left on the other instance, and the notification found nobody listening.
  await database.owner`DELETE FROM ub.presence WHERE connection_id = ${b.key}`;
  const lost = await database.owner`
    SELECT pg_terminate_backend(pid) FROM pg_stat_activity
    WHERE datname = current_database() AND query ILIKE 'listen %'`;
  assert.ok(lost.length > 0);
  assert.deepEqual(await a.next(), {
    type: 'joined',
    channel,
    presence: [{ key: a.key, user: alice.id, state: { name: 'Alice' } }],
  });
  // It listens again.
  b.send({ type: 'broadcast', channel, event: 'hello' });
  assert.equal((await a.next()).event, 'hello');
});

test('presence: errors (not joined, too large); leaving the channel removes the member', async () => {
  await allowRooms();
  const channel = room();
  const alice = await signup();
  const bob = await signup();
  const a = await connect(alice);
  a.send({ type: 'track', channel, ref: 't1' });
  assert.equal((await a.next()).code, 'not_joined');
  a.send({ type: 'join', channel });
  await a.next();
  a.send({ type: 'track', channel, state: { big: 'x'.repeat(5000) } });
  assert.equal((await a.next()).code, 'payload_too_large');

  const b = await connect(bob, [channel]);
  a.send({ type: 'track', channel, state: { n: 1 } });
  await a.next();
  await b.next();
  a.send({ type: 'leave', channel });
  assert.deepEqual((await b.next()).leaves, [{ key: a.key, user: alice.id }]);
});

test('presence: members not refreshed for a while are removed and announced; live ones come back', async () => {
  await allowRooms();
  const channel = room();
  const alice = await signup();
  const bob = await signup();
  const a = await connect(alice, [channel]);
  a.send({ type: 'track', channel, state: { here: true } });
  await a.next();

  // A ghost: a member of a backend that crashed (not refreshed for a minute).
  const ghost = randomUUID();
  await database.owner`
    INSERT INTO ub.presence (channel, connection_id, user_id, state, seen_at)
    VALUES (${channel}, ${ghost}, ${bob.id}, '{}', now() - interval '5 minutes')`;
  const b = await connect(bob, [channel], other);
  assert.deepEqual(
    b.members.map((m: any) => m.key),
    [a.key],
  ); // already hidden from the members

  await server.live.refreshPresence();
  assert.deepEqual(await a.next(), { type: 'presence', channel, joins: [], leaves: [{ key: ghost, user: bob.id }] });
  assert.deepEqual((await b.next()).leaves, [{ key: ghost, user: bob.id }]);

  // Alice's row removed by mistake (say her backend lost the database for a minute): her instance adds it back.
  await database.owner`DELETE FROM ub.presence WHERE connection_id = ${a.key}`;
  await server.live.refreshPresence();
  assert.deepEqual((await b.next()).joins, [{ key: a.key, user: alice.id, state: { here: true } }]);
});

test("presence: ub.realtime_presence_state, run as the user, checks the state: it may change or refuse it", async () => {
  await allowRooms();
  // A hook for these rooms only: `agent` is the user's role, not what the page says; `refuse` is refused (null).
  await database.owner.unsafe(`
    CREATE FUNCTION ub.realtime_presence_state(channel text, state jsonb) RETURNS jsonb
    LANGUAGE sql STABLE AS $$
      SELECT CASE
        WHEN channel NOT LIKE 'room:test-checked-%' THEN state
        WHEN state ? 'refuse' THEN NULL
        ELSE state || jsonb_build_object('agent', ub.has_role('agent'), 'user', ub.user_id())
      END
    $$`);
  try {
    const channel = `room:test-checked-${randomUUID()}`;
    const alice = await signup();
    const bob = await signup();
    const a = await connect(alice, [channel]);
    const b = await connect(bob, [channel], other);

    // The page says it's an agent: the backend stores and announces what the hook returned.
    a.send({ type: 'track', channel, state: { name: 'Alice', agent: true } });
    const checked = { name: 'Alice', agent: false, user: alice.id };
    assert.deepEqual((await a.next()).joins, [{ key: a.key, user: alice.id, state: checked }]);
    assert.deepEqual((await b.next()).joins, [{ key: a.key, user: alice.id, state: checked }]);

    // Null: refused, as an error to that socket only; its state before stays.
    a.send({ type: 'track', channel, state: { refuse: true }, ref: 'r1' });
    const refused = await a.next();
    assert.equal(refused.code, 'presence_forbidden');
    assert.equal(refused.ref, 'r1');
    const [row] = await database.owner`SELECT state FROM ub.presence WHERE connection_id = ${a.key}`;
    assert.deepEqual(row!.state, checked);

    // Added back by the refresh: with the checked state, not the page's.
    await database.owner`DELETE FROM ub.presence WHERE connection_id = ${a.key}`;
    await server.live.refreshPresence();
    assert.deepEqual((await b.next()).joins, [{ key: a.key, user: alice.id, state: checked }]);
  } finally {
    await database.owner.unsafe('DROP FUNCTION ub.realtime_presence_state(text, jsonb)');
  }
});

test('presenceState in Node: what a member shows, asked as the user, in place of the SQL function', async () => {
  await allowRooms();
  const alice = await signup();
  const channel = room();
  const presenceState: RealtimeOptions['presenceState'] = (on, state, ub) => {
    const { name, refuse } = state as { name?: string; refuse?: string };
    if (refuse === 'null') return null;
    if (refuse === 'undefined') return undefined; // a forgotten `return`
    if (refuse === 'role') ub.hasRoleOrThrow('admin');
    if (refuse === 'mistake') throw new TypeError('a mistake in the rule');
    return { on, name, agent: ub.hasRole('agent'), user: ub.getCurrentUserOrThrow().id };
  };
  // Each on its own: who may join stays the SQL function's.
  await withRules({ presenceState }, async (on) => {
    assert.deepEqual(await tries(alice, 'room:general', on), FORBIDDEN);
    const a = await connect(alice, [channel], on);
    const b = await connect(await signup(), [channel], other);
    const tracks = async (state: object) => {
      a.send({ type: 'track', channel, state });
      const { code, joins } = await a.next();
      return code ?? joins[0].state;
    };

    // The page says it's an agent.
    const checked = { on: channel, name: 'Alice', agent: false, user: alice.id };
    assert.deepEqual(await tracks({ name: 'Alice', agent: true }), checked);
    assert.deepEqual((await b.next()).joins[0].state, checked);

    // Refused, or a mistake in the rule: its state before stays.
    for (const refuse of ['null', 'undefined', 'role']) {
      assert.equal(await tracks({ refuse }), 'presence_forbidden', refuse);
    }
    assert.equal(await tracks({ refuse: 'mistake' }), 'internal_error');
    const [row] = await database.owner`SELECT state FROM ub.presence WHERE connection_id = ${a.key}`;
    assert.deepEqual(row!.state, checked);

    await database.owner`SELECT ub.grant_role(${alice.id}, 'agent')`;
    assert.deepEqual(await tracks({ name: 'Alice' }), { ...checked, agent: true });
  });
});

test('presence: a hook that fails refuses the state, never lets the page say what it wants', async () => {
  await allowRooms();
  const channel = room();
  const alice = await signup();
  const a = await connect(alice, [channel]);
  a.send({ type: 'track', channel, state: { name: 'Alice' } });
  await a.next();
  const broken = [
    // A function the hook calls doesn't exist (a typo): 42883, like a missing hook.
    `CREATE FUNCTION ub.realtime_presence_state(channel text, state jsonb) RETURNS jsonb
     LANGUAGE sql STABLE AS $$ SELECT state || jsonb_build_object('agent', ub.has_rolle('agent')) $$`,
    // Another signature (json, not jsonb): not the hook the backend calls.
    `CREATE FUNCTION ub.realtime_presence_state(channel text, state json) RETURNS json
     LANGUAGE sql STABLE AS $$ SELECT state $$`,
  ];
  for (const hook of broken) {
    // One transaction: the owner's pool has 2 connections, and the setting must hold for this CREATE, and only for it.
    await database.owner.begin(async (sql) => {
      await sql.unsafe('SET LOCAL check_function_bodies = off');
      await sql.unsafe(hook);
    });
    try {
      a.send({ type: 'track', channel, state: { name: 'Alice', agent: true } });
      assert.equal((await a.next()).type, 'error', hook);
      const [row] = await database.owner`SELECT state FROM ub.presence WHERE connection_id = ${a.key}`;
      assert.deepEqual(row!.state, { name: 'Alice' }, hook);
    } finally {
      await database.owner.unsafe('DROP FUNCTION IF EXISTS ub.realtime_presence_state(text, jsonb)');
      await database.owner.unsafe('DROP FUNCTION IF EXISTS ub.realtime_presence_state(text, json)');
    }
  }
});
