/**
 * Live channels over WebSocket (docs/realtime.md, step 3) on real servers, PostgreSQL migrated by Flyway with the
 * demo's db/ folder: login (token message, cookie from the same origin), join and its authorization, broadcast to the
 * others in the channel (not the sender), relay between two instances, errors, logout. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import WebSocket from 'ws';

import { type RunningServer, start } from '../src/server.ts';
import { type Database, startDatabase } from './support.ts';

const PASSWORD = 'correct-horse-battery';

let database: Database;
let server: RunningServer;
let other: RunningServer;

before(async () => {
  database = await startDatabase();
  server = await start({ env: database.env(), handleSignals: false });
  other = await start({ env: database.env(), handleSignals: false });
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
}

async function signup(): Promise<User> {
  const response = await fetch(`http://localhost:${server.port}/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `user-${randomUUID()}@example.com`, password: PASSWORD }),
  });
  assert.equal(response.status, 201);
  const body = (await response.json()) as { user: { id: string }; token: string };
  return { id: body.user.id, token: body.token };
}

const sockets: Socket[] = [];

/** A WebSocket with a queue of received messages. */
class Socket {
  readonly ws: WebSocket;
  readonly #messages: any[] = [];
  readonly #waiting: ((message: any) => void)[] = [];
  closed: Promise<{ code: number; reason: string }>;

  constructor(on: RunningServer, headers: Record<string, string> = {}) {
    this.ws = new WebSocket(`ws://localhost:${on.port}/realtime/socket`, { headers });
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
  for (const channel of channels) {
    socket.send({ type: 'join', channel });
    assert.deepEqual(await socket.next(), { type: 'joined', channel });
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

test('joining runs realtime.authorize; refused channels are errors, the socket stays open', async () => {
  const alice = await signup();
  const bob = await signup();
  const project = (await (
    await fetch(`http://localhost:${server.port}/rpc/create_project`, {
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

test('the session cookie logs in, from the same origin only', async () => {
  const alice = await signup();
  const cookie = `unobase_session=${alice.token}`;
  const same = new Socket(server, { Cookie: cookie, Origin: `http://localhost:${server.port}` });
  await same.opened();
  assert.equal((await same.next()).type, 'ready');

  // Another site's page opening a socket to the backend: the cookie is ignored, it must log in itself.
  const foreign = new Socket(server, { Cookie: cookie, Origin: 'https://evil.example' });
  await foreign.opened();
  foreign.send({ type: 'join', channel: 'user' });
  assert.equal((await foreign.next()).code, 'unauthorized');
});

test('logout closes the sockets of that session with 4401', async () => {
  const alice = await signup();
  const a = await connect(alice, ['user']);
  const response = await fetch(`http://localhost:${server.port}/auth/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.token}` },
  });
  assert.equal(response.status, 204);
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
  const ws = new WebSocket(`ws://localhost:${server.port}/rpc/hello`);
  const error = await new Promise<Error>((resolve) => ws.once('error', resolve));
  assert.match(error.message, /404/);
});
