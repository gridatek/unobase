/**
 * Channels (docs/features/realtime.md) on real servers, PostgreSQL migrated by Flyway with the demo's db/ folder: login (token
 * message, cookie from the app's own origin), who may join, what an app or the backend sends to the others, on two
 * instances, errors, limits, logout, who is there. What is saved: saved.it.ts. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { Socket } from 'node:net';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import WebSocket from 'ws';

import { auth } from '@unobase/auth';
import { ApiError, type TransactionSql } from '@unobase/core';
import { allFeatures, type Database, RealtimeSocket, type RunningServer, start, startDatabase } from '@unobase/testing';

import { realtime, type RealtimeChannel } from '../src/index.ts';
import { Presence } from '../src/presence.ts';

import { CHANNELS, closeSockets, connect as connectTo, quiet, signup as signupOn, type User } from './users.ts';

let database: Database;
let server: RunningServer;
let other: RunningServer;

before(async () => {
  database = await startDatabase();
  server = await start({ env: database.env(), features: allFeatures(CHANNELS) });
  other = await start({ env: database.env(), features: allFeatures(CHANNELS) });
});

after(async () => {
  closeSockets();
  await server?.close();
  await other?.close();
  await database?.stop();
});

const signup = () => signupOn(server);
const connect = (user: User, channels: string[] = [], on: RunningServer = server) => connectTo(user, channels, on);

test('what an app sends reaches the others in the channel, not the sender', async () => {
  const alice = await signup();
  const bob = await signup();
  const a = await connect(alice, ['room:lobby']);
  const b = await connect(bob, ['room:lobby']);

  a.send({ type: 'send', channel: 'room:lobby', event: 'message', payload: { text: 'hi' } });
  assert.deepEqual(await b.next(), {
    type: 'message',
    channel: 'room:lobby',
    event: 'message',
    payload: { text: 'hi' },
    from: alice.id,
  });
  await quiet(a);
});

test('a message through one instance reaches the connections of another', async () => {
  const alice = await signup();
  const bob = await signup();
  const a = await connect(alice, ['room:lobby'], server);
  const b = await connect(bob, ['room:lobby'], other);
  a.send({ type: 'send', channel: 'room:lobby', event: 'typing', payload: { on: true } });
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

  tab1.send({ type: 'send', channel: 'user', event: 'theme', payload: 'dark' });
  assert.deepEqual(await tab2.next(), {
    type: 'message',
    channel: 'user',
    event: 'theme',
    payload: 'dark',
    from: alice.id,
  });
  await quiet(bobs);
});

test("joining asks the channel's rule; refused channels are errors, the socket stays open", async () => {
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
  for (const channel of [`project:${project.id}`, 'project:none', `user:${alice.id}`, 'agents', 'room', 'room:1:chat']) {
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

/** Joins a channel: `joined`, or its error. */
async function tries(user: User, channel: string, on: RunningServer = server): Promise<string> {
  const { answer } = await (await connect(user, [], on)).join(channel);
  return answer.code ?? answer.type;
}

const FORBIDDEN = 'channel_forbidden';
const FAILED = 'internal_error';

test("a rule whose query fails: an error, not a refusal", async () => {
  const alice = await signup();
  const mistakes = [
    // A typo.
    `SELECT ub.has_rolle('agent')`,
    // A table it may not read: the same code as a refusal, 42501.
    'SELECT 1 FROM ub.sessions',
  ];
  for (const query of mistakes) {
    const authorize: RealtimeChannel['authorize'] = async (_channel, ub) =>
      (await ub.db.transaction((sql) => sql.unsafe(query))).length > 0;
    await withChannels([{ name: 'room:*', authorize }], async (on) => {
      assert.equal(await tries(alice, 'room:lobby', on), FAILED, query);
    });
  }
});

/** A backend with these channels, on the same database. */
async function withChannels(
  channels: RealtimeChannel[],
  work: (on: RunningServer) => Promise<void>,
  settings: Record<string, string> = {},
): Promise<void> {
  const on = await start({ env: { ...database.env(), ...settings }, features: [auth(), realtime(channels)] });
  try {
    await work(on);
  } finally {
    await on.close();
  }
}

test("each channel has its own rule, asked as the user", async () => {
  const alice = await signup();
  const asked: unknown[] = [];
  const rule = (name: string, answer: boolean): RealtimeChannel => ({
    name,
    authorize: async (channel, ub) => {
      const [row] = await ub.db.transaction((sql) => sql`SELECT ub.user_id() AS sql, current_setting('role') AS role`);
      asked.push({ rule: name, channel, node: ub.getCurrentUserOrThrow().id, ...row });
      return answer;
    },
  });
  // The first that has the name, as with routes.
  await withChannels([rule('room:staff', false), rule('room:*', true), rule('team:*:chat', true)], async (on) => {
    const as = { node: alice.id, sql: alice.id, role: 'ub_caller' };
    for (const [channel, name, answer] of [
      ['room:42', 'room:*', 'joined'],
      ['room:staff', 'room:staff', FORBIDDEN],
      ['team:7:chat', 'team:*:chat', 'joined'],
    ]) {
      asked.length = 0;
      assert.equal(await tries(alice, channel!, on), answer, channel);
      assert.deepEqual(asked, [{ rule: name, channel, ...as }]);
    }

    // One that isn't listed.
    asked.length = 0;
    for (const channel of ['room', 'room:1:chat', 'team:7', 'rooms:42']) {
      assert.equal(await tries(alice, channel, on), FORBIDDEN, channel);
    }
    // The user's own channel, and another's.
    assert.equal(await tries(alice, 'user', on), 'joined');
    assert.equal(await tries(alice, `user:${alice.id}`, on), FORBIDDEN);
    assert.deepEqual(asked, []);
  });
});

test('only true lets in', async () => {
  const alice = await signup();
  let answer: unknown;
  await withChannels([{ name: 'room:*', authorize: async () => answer as boolean }], async (on) => {
    // The rows of a query, for one: an empty array would be true too.
    for (answer of [undefined, null, 'yes', 1, [], [{ ok: true }], false]) {
      assert.equal(await tries(alice, 'room:node', on), FORBIDDEN, JSON.stringify(answer));
    }
    answer = true;
    assert.equal(await tries(alice, 'room:node', on), 'joined');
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
    assert.equal(await tries(alice, 'agents', on), FORBIDDEN);

    await database.owner`SELECT ub.grant_role(${alice.id}, 'agent')`;
    assert.equal((await join()).type, 'joined');

    await database.owner`SELECT ub.revoke_role(${alice.id}, 'agent')`;
    await on.realtime.recheckAll();
    const { code, message } = await a.next();
    assert.deepEqual([code, message], [FORBIDDEN, 'No longer allowed in this channel']);
    // Out of the saved messages too.
    await database.owner`SELECT ub.publish('agents', 'secret')`;
    await quiet(a);
  };
  const rules: RealtimeChannel['authorize'][] = [
    (_channel, ub) => ub.hasRole('agent'),
    (_channel, ub) => {
      ub.hasRoleOrThrow('agent');
      return true;
    },
    async (_channel, ub) => {
      await ub.db.transaction((sql) => sql`SELECT ub.has_role_or_throw('agent')`);
      return true;
    },
  ];
  for (const authorize of rules) await withChannels([{ name: 'agents', authorize }], check);
});

test('a rule that fails does not stop the check of the other channels', async () => {
  let [broken, allowed] = [false, true];
  const channels: RealtimeChannel[] = [
    {
      name: 'room:*',
      authorize: () => {
        if (broken) throw new TypeError('a mistake in the rule');
        return true;
      },
    },
    { name: 'agents', authorize: () => allowed },
  ];
  await withChannels(channels, async (on) => {
    const a = await connect(await signup(), ['room:42', 'agents'], on);
    [broken, allowed] = [true, false];
    await on.realtime.recheckAll();
    const { code, channel } = await a.next();
    assert.deepEqual([code, channel], [FORBIDDEN, 'agents']);
    // The one that failed isn't a refusal.
    await on.broadcast('room:42', 'hello');
    assert.equal((await a.next()).event, 'hello');
  });
});

test('a rule that fails, or never ends: an error, not a refusal; the socket goes on', async () => {
  const alice = await signup();
  const authorize = (channel: string) => {
    if (channel === 'room:broken') throw new TypeError('a mistake in the rule');
    return channel === 'room:endless' ? new Promise<boolean>(() => {}) : true;
  };
  await withChannels([{ name: 'room:*', authorize }], async (on) => {
    assert.equal(await tries(alice, 'room:broken', on), FAILED);
    const a = await connect(alice, [], on);
    a.send({ type: 'join', channel: 'room:endless' });
    assert.equal((await a.next()).code, 'internal_error');
    a.send({ type: 'join', channel: 'room:fine' });
    assert.equal((await a.next()).type, 'joined');
  }, { 'apps.api.function-timeout-seconds': '1' });
});

test('ub.broadcast: to everyone in the channel, on every instance, once each, and nobody else; nothing is stored', async () => {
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
      assert.deepEqual(await socket.next(), { type: 'message', channel, event: 'tick', payload, from: null });
    }
    await quiet(socket, 200);
  }
  await quiet(outside, 200);
  const [stored] = await database.owner`SELECT count(*)::int AS n FROM ub.events WHERE channel = ${channel}`;
  assert.equal(stored!.n, 0);

  // A user's own devices.
  const mine = await connect(alice, ['user'], other);
  await server.broadcast(`user:${alice.id}`, 'hello');
  assert.deepEqual(await mine.next(), { type: 'message', channel: 'user', event: 'hello', payload: {}, from: null });
});

test('onMessage: what an app sends goes to the project, as the user, and the channel gets what it broadcasts', async () => {
  const alice = await signup();
  const channel = 'room:game';
  const seen: unknown[] = [];
  const onMessage: RealtimeChannel['onMessage'] = async (on, event, payload, ub) => {
    const player = ub.getCurrentUserOrThrow().id;
    const [row] = await ub.db.transaction((sql) => sql`SELECT ub.user_id() AS sql`);
    seen.push({ on, event, payload, player, ...row });
    const { x } = payload as { x: number };
    if (x > 100) throw ApiError.badRequest('too_far', 'One step at a time');
    await ub.broadcast(on, 'moved', { player, x });
  };
  await withChannels([{ name: 'room:*', authorize: () => true, onMessage }], async (on) => {
    const a = await connect(alice, [channel, 'user'], on);
    const b = await connect(await signup(), [channel], on);
    const moved = (x: number) => ({ type: 'message', channel, event: 'moved', payload: { player: alice.id, x }, from: null });
    const move = (payload: object, ref?: string) => a.send({ type: 'send', channel, event: 'move', payload, ref });

    move({ x: 1, points: 1000 });
    assert.deepEqual(await a.next(), moved(1));
    assert.deepEqual(await b.next(), moved(1));
    assert.deepEqual(seen, [{ on: channel, event: 'move', payload: { x: 1, points: 1000 }, player: alice.id, sql: alice.id }]);

    // Refused: only the player who sent it is told, and why.
    a.ownCodes.add('too_far');
    move({ x: 1000 }, 'r1');
    assert.deepEqual(await a.next(), { type: 'error', code: 'too_far', message: 'One step at a time', channel, ref: 'r1' });
    // One player's messages keep their order.
    for (let x = 2; x <= 15; x++) move({ x });
    for (let x = 2; x <= 15; x++) assert.deepEqual(await b.next(), moved(x));

    // Between a user's own devices: directly, as who may join it isn't asked either.
    const phone = await connect(alice, ['user'], on);
    seen.length = 0;
    phone.send({ type: 'send', channel: 'user', event: 'theme', payload: 'dark' });
    let message = await a.next();
    while (message.event === 'moved') message = await a.next();
    assert.deepEqual([message.event, message.from, seen], ['theme', alice.id, []]);
  });
});

test("onMessage: its errors are a route's, for the sender; the socket goes on", async () => {
  const onMessage: RealtimeChannel['onMessage'] = async (channel, event, _payload, ub) => {
    if (event === 'role') ub.hasRoleOrThrow('admin');
    if (event === 'raise') await ub.db.transaction((sql) => sql.unsafe(`DO $$ BEGIN RAISE EXCEPTION 'Sold out'; END $$`));
    if (event === 'mistake') throw new TypeError('a mistake in the code');
    if (event === 'endless') await new Promise(() => {});
    await ub.broadcast(channel, event);
  };
  await withChannels([{ name: 'room:*', authorize: () => true, onMessage }], async (on) => {
    const a = await connect(await signup(), ['room:game'], on);
    for (const code of ['forbidden', 'function_error']) a.ownCodes.add(code);
    const answer = async (event: string) => {
      a.send({ type: 'send', channel: 'room:game', event });
      const { code, message, type } = await a.next();
      return code ? [code, message] : type;
    };
    assert.deepEqual(await answer('role'), ['forbidden', 'This needs the admin role']);
    assert.deepEqual(await answer('raise'), ['function_error', 'Sold out']);
    assert.equal((await answer('mistake'))[0], 'internal_error');
    assert.equal((await answer('endless'))[0], 'internal_error');
    assert.equal(await answer('fine'), 'message');
  }, { 'apps.api.function-timeout-seconds': '1' });
});

test('ub.recheckChannel: whoever the rule refuses now is out at once, whatever their instance; the others stay', async () => {
  const [alice, bob] = [await signup(), await signup()];
  const channel = 'room:game';
  const players = new Set([alice.id, bob.id]);
  const asked: string[] = [];
  const authorize: RealtimeChannel['authorize'] = (_channel, ub) => {
    const { id } = ub.getCurrentUserOrThrow();
    asked.push(id);
    return players.has(id);
  };
  await withChannels([{ name: 'room:*', authorize }], async (on) => {
    const a = await connect(alice, [channel], on);
    const b = await connect(bob, [channel], on);
    const out = { type: 'error', code: 'channel_forbidden', message: 'No longer allowed in this channel', channel };

    // Asked through another instance, for this player only.
    asked.length = 0;
    players.delete(bob.id);
    await server.recheckChannel(channel, bob.id);
    assert.deepEqual(await b.next(), out);
    assert.deepEqual(asked, [bob.id]);
    await server.broadcast(channel, 'next');
    assert.equal((await a.next()).event, 'next');
    await quiet(b, 200);

    // For everyone, in SQL.
    players.clear();
    await database.owner`SELECT ub.recheck_channel(${channel})`;
    assert.deepEqual(await a.next(), out);
  });
});

test('channels that would stay closed, or open, without a word are refused', () => {
  const authorize = () => true;
  const refused = (channels: unknown, message: RegExp) =>
    assert.throws(() => realtime(channels as RealtimeChannel[]), message, JSON.stringify(channels));

  for (const channels of [{ authorize }, 'room:*', [null], ['room:*']]) refused(channels, /realtime: a list of channels/);
  refused([{ name: 'room:*', authorise: authorize }], /realtime "room:\*": unknown option "authorise"/);
  for (const name of [undefined, 1, '', 'a b', 'room:', 'room*', 'room:*x', '*', '*:1', 'user', 'user:*']) {
    refused([{ name, authorize }], /realtime: ".*" can't be a channel's name/);
  }
  // All the problems at once.
  refused([{ authorize }, { name: 'room:*', authorize }, { name: 'agents' }], /can't be a channel's name[^]*nobody could join it/);
  // Longer than any channel.
  refused([{ name: 'x'.repeat(201), authorize }], /can't be a channel's name/);
  // Not a function: an app's messages, or its state, would go to the others unchecked.
  for (const rule of ['authorize', 'onMessage', 'presenceState']) {
    for (const value of [null, false, true, 'yes']) {
      refused([{ name: 'room:*', public: true, [rule]: value }], new RegExp(`realtime "room:\\*": ${rule} must be a function`));
    }
  }
  for (const value of [null, 1, 'true']) refused([{ name: 'room:*', authorize, public: value }], /realtime "room:\*": public must be true or false/);
  // Nobody could join it.
  refused([{ name: 'room:*' }], /realtime "room:\*": nobody could join it/);
  refused([{ name: 'room:*', public: false, onMessage: () => {} }], /nobody could join it/);
  // Never asked: the one before has all its names.
  refused([{ name: 'room:*', authorize }, { name: 'room:staff', authorize }], /realtime "room:staff": never used, "room:\*" comes before/);
  refused([{ name: 'room:*', authorize }, { name: 'room:*', public: true }], /realtime "room:\*": never used/);

  realtime([]);
  realtime([{ name: 'x'.repeat(200), authorize, onMessage: undefined, presenceState: undefined, public: undefined }]);
  realtime([{ name: 'room:staff', authorize }, { name: 'room:*', authorize }, { name: 'room:*:chat', authorize }, { name: 'users:online', public: true }]);
});

test('errors: not joined, invalid messages, names and payloads; the socket stays open', async () => {
  const alice = await signup();
  const a = await connect(alice);
  const cases: [object | string, string][] = [
    [{ type: 'send', channel: 'room:lobby', event: 'x' }, 'not_joined'],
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
  a.send({ type: 'send', channel: 'room:lobby', event: '1bad' });
  assert.equal((await a.next()).code, 'invalid_message');
  a.send({ type: 'send', channel: 'room:lobby', event: 'big', payload: 'x'.repeat(5000) });
  assert.equal((await a.next()).code, 'payload_too_large');

  a.send({ type: 'ping' });
  assert.deepEqual(await a.next(), { type: 'pong' });
});

test('before login: only auth and ping; a bad token closes with 4401', async () => {
  const s = new RealtimeSocket(server.port);
  await s.opened();
  s.send({ type: 'join', channel: 'user' });
  assert.equal((await s.next()).code, 'unauthorized');
  s.send({ type: 'ping' });
  assert.equal((await s.next()).type, 'pong');
  s.send({ type: 'auth', token: 'wrong' });
  assert.equal((await s.next()).code, 'unauthorized');
  assert.equal((await s.closed).code, 4401);

  // With nothing to log in with: told at once.
  const visitor = new RealtimeSocket(server.port);
  await visitor.opened();
  visitor.send({ type: 'auth' });
  assert.equal((await visitor.next()).code, 'unauthorized');
  assert.equal((await visitor.closed).code, 4401);
});

test("a login that can't be checked, the database being away: not closed as a bad token, so the app comes back", { timeout: 20_000 }, async (t) => {
  const alice = await signup();
  const open = await connect(alice, []);
  const s = new RealtimeSocket(server.port);
  await s.opened();
  t.mock.method(console, 'error', () => {});
  await database.owner`ALTER TABLE ub.sessions RENAME TO away`;
  try {
    // The connection's first token, and the next one of a connection that has one (external mode).
    for (const socket of [s, open]) {
      socket.send({ type: 'auth', token: alice.token });
      assert.equal((await socket.next()).code, 'internal_error');
      assert.equal((await socket.closed).code, 1011);
    }
  } finally {
    await database.owner`ALTER TABLE ub.away RENAME TO sessions`;
  }
});

test('the session cookie logs in, from the app\'s own origins only', async () => {
  const alice = await signup();
  const same = new RealtimeSocket(server.port, { Cookie: alice.cookie, Origin: `http://localhost:${server.port}` });
  await same.opened();
  assert.equal((await same.next()).type, 'ready');
  // The app doesn't know that the cookie did it.
  same.send({ type: 'auth' });
  same.send({ type: 'ping' });
  assert.equal((await same.next()).type, 'pong');

  // the frontend's page, whose host forwards /api under another Host.
  const forwarded = new RealtimeSocket(server.port, { Cookie: alice.cookie, Origin: server.config.appUrl });
  await forwarded.opened();
  assert.equal((await forwarded.next()).type, 'ready');

  // Another site's page opening a socket to the backend: the cookie is ignored, it must log in itself.
  const foreign = new RealtimeSocket(server.port, { Cookie: alice.cookie, Origin: 'https://evil.example' });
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

test('more than 30 messages in a second: the rest is dropped, with rate_limited and its channel', async () => {
  const a = await connect(await signup(), ['room:lobby']);
  await new Promise((r) => setTimeout(r, 1100)); // a new one-second window: the auth message counted in the last
  for (let i = 0; i < 35; i++) a.send({ type: 'ping' });
  const answers = [];
  for (let i = 0; i < 35; i++) answers.push((await a.next()).type);
  assert.equal(answers.filter((t) => t === 'pong').length, 30);
  assert.equal(answers.filter((t) => t === 'error').length, 5);
  await new Promise((r) => setTimeout(r, 1100));
  for (let i = 0; i < 31; i++) a.send({ type: 'send', channel: 'room:lobby', event: 'x', ref: String(i) });
  const { message: _message, ...limited } = await a.next();
  assert.deepEqual(limited, { type: 'error', code: 'rate_limited', channel: 'room:lobby', ref: '30' });
});

test('an app back in 20 channels at once, with its state in each: none is dropped, they take their turn', async () => {
  const a = await connect(await signup());
  const rooms = Array.from({ length: 20 }, room);
  for (const channel of rooms) a.send({ type: 'join', channel });
  for (const channel of rooms) a.send({ type: 'track', channel, state: { channel } });
  const shown = new Set<string>();
  while (shown.size < rooms.length) {
    const message = await a.next();
    assert.notEqual(message.type, 'error', JSON.stringify(message));
    if (message.type === 'presence') shown.add(message.channel);
  }
});

test('a slow rule: the connection still answers, so the app keeps it', async () => {
  let let_in!: (answer: boolean) => void;
  const authorize = () => new Promise<boolean>((resolve) => (let_in = resolve));
  await withChannels([{ name: 'room:*', authorize }], async (on) => {
    const a = await connect(await signup(), [], on);
    a.send({ type: 'join', channel: 'room:slow' });
    while (!let_in) await new Promise((r) => setTimeout(r, 10));
    a.send({ type: 'ping' });
    assert.deepEqual(await a.next(1000), { type: 'pong' });
    let_in(true);
    assert.equal((await a.next()).type, 'joined');
  });
});

/** Runs `work` while the database doesn't say who is logged in: the sessions are locked. */
const sessionsLocked = (work: () => Promise<void>) =>
  database.owner.begin(async (sql) => {
    await sql`LOCK TABLE ub.sessions`;
    await work();
  });

test("messages that wait for a slow database aren't read further: the rest stays with the app", async () => {
  const COUNT = 4000;
  const { token } = await signup();
  // The backend's end of it.
  let connection!: Socket;
  const received = (message: unknown) => void (connection = (message as { socket: Socket }).socket);
  subscribe('net.server.socket', received);
  const socket = new RealtimeSocket(server.port);
  await socket.opened();
  unsubscribe('net.server.socket', received);
  await sessionsLocked(async () => {
    socket.send({ type: 'auth', token });
    // 60 MB.
    const message = JSON.stringify({ type: 'unknown', padding: 'x'.repeat(15_000) });
    for (let i = 0; i < COUNT; i++) socket.ws.send(message);
    await sleep(1000);
    assert.ok(connection.bytesRead > 0 && connection.bytesRead < 5_000_000, `${connection.bytesRead} bytes read`);
  });
  // Then all of them are read and answered: `ready`, and an error each.
  assert.equal((await socket.next()).type, 'ready');
  for (let i = 0; i < COUNT; i++) assert.equal((await socket.next()).type, 'error');
  socket.close();
});

test('the sessions are checked one round at a time, when one lasts longer than the time between them', async (t) => {
  closeSockets(); // those of the other tests, which their backends check too
  t.mock.timers.enable({ apis: ['setInterval'] });
  await withChannels([], async (on) => {
    await connect(await signup(), [], on);
    const checks = async () => {
      const [row] = await database.owner`
        SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%"sessions"%'`;
      return row!.n;
    };
    await sessionsLocked(async () => {
      for (let round = 0; round < 3; round++) {
        t.mock.timers.tick(30_000);
        await sleep(200);
        assert.equal(await checks(), 1);
      }
    });
  });
});

test("no login in time: closed, but a visitor of the public channels; with a token that a slow database didn't check yet, for the app to come back", async () => {
  const { token } = await signup();
  await withChannels([{ name: 'news', public: true }], async (on) => {
    const [silent, visitor, slow] = [new RealtimeSocket(on.port), new RealtimeSocket(on.port), new RealtimeSocket(on.port)];
    await Promise.all([silent.opened(), visitor.opened(), slow.opened()]);
    visitor.send({ type: 'auth' });
    assert.equal((await visitor.next()).type, 'ready');
    await sessionsLocked(async () => {
      slow.send({ type: 'auth', token });
      const closed = await Promise.all([silent.closed, slow.closed]);
      assert.deepEqual(closed.map(({ code }) => code), [4401, 1011]);
    });
    await sleep(100);
    assert.equal(visitor.ws.readyState, WebSocket.OPEN);
    visitor.close();
  });
});

test("an app that doesn't answer (a phone asleep) doesn't hold up the backend's stop", { timeout: 20_000 }, async () => {
  const stopping = await start({ env: database.env(), features: allFeatures(CHANNELS) });
  const { ws } = await connect(await signup(), [], stopping);
  ws.pause();
  const from = Date.now();
  await stopping.close();
  assert.ok(Date.now() - from < 5000, `${Date.now() - from} ms`);
  ws.terminate();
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

test('presence: track is announced to everyone in the channel (the tracker included); joining gets the members', async () => {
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
  b.send({ type: 'send', channel, event: 'hello' });
  assert.equal((await a.next()).event, 'hello');
});

test('presence: errors (not joined, too large); leaving the channel removes the member', async () => {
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

  await server.realtime.refreshPresence();
  assert.deepEqual(await a.next(), { type: 'presence', channel, joins: [], leaves: [{ key: ghost, user: bob.id }] });
  assert.deepEqual((await b.next()).leaves, [{ key: ghost, user: bob.id }]);

  // Alice's row removed by mistake (say her backend lost the database for a minute): her instance adds it back.
  await database.owner`DELETE FROM ub.presence WHERE connection_id = ${a.key}`;
  await server.realtime.refreshPresence();
  assert.deepEqual((await b.next()).joins, [{ key: a.key, user: alice.id, state: { here: true } }]);
});

test('presenceState: what a member shows the others, asked as the user', async () => {
  const alice = await signup();
  const channel = room();
  const presenceState: RealtimeChannel['presenceState'] = (on, state, ub) => {
    const { name, refuse } = state as { name?: string; refuse?: string };
    if (refuse === 'null') return null;
    if (refuse === 'undefined') return undefined; // a forgotten `return`
    if (refuse === 'role') ub.hasRoleOrThrow('admin');
    if (refuse === 'mistake') throw new TypeError('a mistake in the rule');
    return { on, name, agent: ub.hasRole('agent'), user: ub.getCurrentUserOrThrow().id };
  };
  await withChannels([{ name: 'room:*', authorize: () => true, presenceState }], async (on) => {
    const a = await connect(alice, [channel], on);
    const b = await connect(await signup(), [channel], other);
    const tracks = async (state: object) => {
      a.send({ type: 'track', channel, state });
      const { code, joins } = await a.next();
      return code ?? joins[0].state;
    };

    // The app says it's an agent.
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

    // Added back by the refresh: with the checked state, not the app's.
    await database.owner`DELETE FROM ub.presence WHERE connection_id = ${a.key}`;
    await on.realtime.refreshPresence();
    assert.deepEqual((await b.next()).joins, [{ key: a.key, user: alice.id, state: checked }]);
    await a.next();

    await database.owner`SELECT ub.grant_role(${alice.id}, 'agent')`;
    assert.deepEqual(await tracks({ name: 'Alice' }), { ...checked, agent: true });
  });
});

/** Wait for the backend to reach a lock held by this test's transaction. */
async function waitForBlockedQuery(sql: TransactionSql) {
  for (let i = 0; i < 100; i++) {
    const [waiting] = await sql`SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
    if (waiting) return;
    await sleep(20);
  }
  assert.fail('the presence query did not reach the lock');
}

test('presence: leaving while a refresh runs cannot bring the member back', { timeout: 15_000 }, async () => {
  const channel = room();
  const member = { key: randomUUID(), user: (await signup()).id, state: {} };
  const left = Promise.withResolvers<void>();
  const events: string[] = [];
  const presence = new Presence(server.db, {
    changed: (_, joins, leaves) => {
      events.push(joins.length ? 'joined' : 'left');
      if (leaves.length) left.resolve();
    },
    relay: async () => {},
  });
  await presence.show(channel, member, () => true);
  let refresh!: Promise<void>;
  await database.owner.begin(async (sql) => {
    // The refresh needs the users table to reinsert members. Deletion can still run.
    await sql`LOCK TABLE ub.users`;
    refresh = presence.refresh();
    await waitForBlockedQuery(sql);
    presence.hide(channel, member.key);
    await Promise.race([left.promise, sleep(300)]);
  });
  await Promise.all([refresh, left.promise]);
  assert.deepEqual((await presence.members([channel])).get(channel), []);
  assert.deepEqual(events, ['joined', 'left']);
});

test('presence: tracking again waits for the previous removal on this connection only', async (t) => {
  const channel = room();
  const user = await signup();
  const a = await connect(user, [channel]);
  const b = await connect(user, [channel]);
  a.send({ type: 'track', channel, state: 'writing' });
  assert.equal((await b.next()).joins[0].state, 'writing');
  // Pause the delete before it locks the row. A row lock would serialize the writes even without the fix.
  await database.owner.unsafe(`
    CREATE FUNCTION public.hold_delete() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      PERFORM pg_advisory_xact_lock(8823);
      RETURN NULL;
    END $$;
    CREATE TRIGGER hold_delete BEFORE DELETE ON ub.presence FOR EACH STATEMENT EXECUTE FUNCTION public.hold_delete()`);
  t.after(async () => { await database.owner`DROP FUNCTION public.hold_delete() CASCADE`; });
  await database.owner.begin(async (sql) => {
    await sql`SELECT pg_advisory_xact_lock(8823)`;
    a.send({ type: 'untrack', channel });
    await waitForBlockedQuery(sql);
    a.send({ type: 'track', channel, state: 'reading' });
    b.send({ type: 'track', channel });
    assert.equal((await b.next()).joins[0].key, b.key);
    await quiet(b, 200);
  });
  assert.equal((await b.next()).leaves[0].key, a.key);
  assert.equal((await b.next()).joins[0].state, 'reading');
  const [row] = await database.owner`SELECT state FROM ub.presence WHERE connection_id = ${a.key}`;
  assert.equal(row!.state, 'reading');
});
