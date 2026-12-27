/**
 * The client's channels when something goes wrong (docs/features/realtime.md, "The app"): a dead connection, a handler that
 * throws, a token that expired, an answer that comes late. With a made-up backend and login server, and a made-up time.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';

// The compiled package, as apps have it (`build` first).
import { type ClientOptions, createClient, type WebSocketLike } from '../dist/index.js';
import { browserStorage, SAVED_TOKENS } from './browser-storage.ts';

const API = 'https://api.example.com';
const LOGIN = 'https://login.example.com';

/** Lets what is ready happen. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await turn();
}

/** Lets this much time pass, and what comes of it happen. */
async function pass(ms: number): Promise<void> {
  mock.timers.tick(ms);
  await settle();
}

/** The computer sleeps: the time passes, the timers don't. */
const sleep = (ms: number) => mock.timers.setTime(Date.now() + ms);

/** The connection, as the backend has it. It opens by itself. */
class Socket implements WebSocketLike {
  static all: Socket[] = [];
  /** What the backend does with each message. */
  static answer: (socket: Socket, message: any) => void = () => {};
  readyState = 1;
  onopen: WebSocketLike['onopen'] = null;
  onmessage: WebSocketLike['onmessage'] = null;
  onclose: WebSocketLike['onclose'] = null;
  onerror: WebSocketLike['onerror'] = null;
  readonly received: any[] = [];

  constructor() {
    Socket.all.push(this);
    setImmediate(() => this.onopen?.({}));
  }
  send(data: string) {
    const message = JSON.parse(data);
    this.received.push(message);
    Socket.answer(this, message);
  }
  close() {}
  say = (message: object) => setImmediate(() => this.onmessage?.({ data: JSON.stringify(message) }));
  drop = (code: number) => setImmediate(() => this.onclose?.({ code, reason: '' }));
}

let client: ReturnType<typeof createClient>;

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  Socket.all = [];
  Socket.answer = (socket, { type, channel, ref }) => {
    if (type === 'auth') socket.say({ type: 'ready', connection: '1' });
    if (type === 'join') socket.say({ type: 'joined', channel, presence: [], position: '1-0-1', ref });
  };
});

afterEach(async () => {
  client.realtime.close();
  await client.external?.logout().catch(() => undefined); // its timer
  mock.timers.reset();
});

/** A client of a backend, that answers its other calls from `answers`. */
function connect(options: ClientOptions, answers: Record<string, () => unknown> = {}) {
  client = createClient({
    backendUrl: API,
    WebSocket: Socket,
    ...options,
    fetch: async (input) => Response.json((await answers[String(input)]?.()) ?? null),
  });
  return client;
}

/** Without `ping`, unless asked. */
const typesOf = (socket: Socket) => socket.received.map((message) => message.type).filter((type) => type !== 'ping');
const saved = (event: string, position: string) => ({ type: 'message', channel: 'user', event, payload: null, from: null, position });

test('a connection gone silent is replaced, from its last position; one that answers, or only receives, stays', async () => {
  let pongs = true;
  const answer = Socket.answer;
  Socket.answer = (socket, message) => {
    if (message.type === 'ping' && pongs) socket.say({ type: 'pong' });
    answer(socket, message);
  };
  const channel = connect({ auth: 'cookie' }).channel('user');
  const received: string[] = [];
  channel.on('*', (_payload, { event }) => received.push(event));
  await settle();
  Socket.all[0]!.say(saved('one', '1-7-1'));
  for (let i = 0; i < 5; i++) await pass(25_000);
  assert.equal(Socket.all.length, 1);

  // A long replay: no pong yet, but messages.
  pongs = false;
  await pass(25_000);
  Socket.all[0]!.say(saved('two', '1-8-1'));
  await settle();
  await pass(10_000);
  assert.equal(Socket.all.length, 1);

  // Nothing anymore, not even an error: the connection is dead.
  await pass(15_000);
  await pass(10_000);
  assert.equal(channel.joined, false);
  await pass(1_000);
  assert.equal(Socket.all.length, 2);
  assert.equal(Socket.all[1]!.received.find((message) => message.type === 'join').position, '1-8-1');
  assert.deepEqual([channel.joined, received], [true, ['one', 'two']]);
});

test('away too long: onResync, for the channels that may have missed something', async () => {
  const client = connect({ auth: 'token', token: 'token' });
  const calls: string[] = [];
  for (const name of ['user', 'room:lobby']) {
    const entered = client.channel(name);
    entered.onResync(() => calls.push(`${name} reloads`));
    entered.onJoined(() => calls.push(`${name} joined`));
  }
  await settle();
  assert.deepEqual(calls, ['user joined', 'room:lobby joined']);

  calls.length = 0;
  Socket.answer = (socket, { type, channel, ref }) => {
    if (type === 'auth') socket.say({ type: 'ready', connection: '2' });
    if (type === 'join') socket.say({ type: 'joined', channel, presence: [], position: '9-0-1', ref, ...(channel === 'user' && { resync: true }) });
  };
  Socket.all[0]!.drop(1006);
  await settle();
  await pass(1_000);
  assert.deepEqual(calls, ['user reloads', 'user joined', 'room:lobby joined']);
});

test('a handler that throws: its error is logged, the other handlers get the message, the connection stays', async () => {
  const log = mock.method(console, 'error', () => {});
  try {
    const client = connect({ auth: 'token', token: 'token' });
    Socket.answer = (socket, { type, channel, ref }) => {
      if (type === 'auth') socket.say({ type: 'ready', connection: '1' });
      if (type === 'join') socket.say({ type: 'joined', channel, presence: [], position: '1-0-1', resync: true, ref });
    };
    const calls: string[] = [];
    /** Two handlers of the same thing: the first one throws. */
    const both = (add: (handler: () => void) => unknown, name: string) => {
      add(() => {
        throw new Error(name);
      });
      add(() => void calls.push(name));
    };
    const channel = client.channel('room:lobby');
    both((handler) => channel.onJoined(handler), 'joined');
    both((handler) => channel.onResync(handler), 'resync');
    both((handler) => channel.onMembers(handler), 'members');
    both((handler) => channel.on('typing', handler), 'message');
    both((handler) => channel.onError(handler), 'error');
    await settle();
    const [socket] = Socket.all;
    socket!.say({ type: 'message', channel: 'room:lobby', event: 'typing', payload: null, from: '2' });
    socket!.say({ type: 'error', code: 'rate_limited', message: '', channel: 'room:lobby' });
    await settle();

    const all = ['error', 'joined', 'members', 'message', 'resync'];
    assert.deepEqual(calls.sort(), all);
    assert.deepEqual(log.mock.calls.map((call) => (call.arguments[1] as Error).message).sort(), all);
    await pass(10_000);
    assert.deepEqual([Socket.all.length, client.realtime.connected], [1, true]);
  } finally {
    log.mock.restore();
  }
});

test("left and entered again before the backend's answer: only the last one counts", async () => {
  const client = connect({ auth: 'token', token: 'token' });
  client.channel('user');
  await settle();
  const [socket] = Socket.all;
  const asked: { ref: string }[] = [];
  Socket.answer = (_socket, message) => void (message.type === 'join' && asked.push(message));

  const first = client.channel('room:42');
  first.leave();
  await settle();
  const second = client.channel('room:42');
  let joined = 0;
  second.onJoined(() => joined++);
  await settle();
  assert.equal(asked.length, 2);
  // The backend answers in order: the first join, then the leave, then the second one.
  socket!.say({ type: 'joined', channel: 'room:42', presence: [], position: '1-0-1', ref: asked[0]!.ref });
  await settle();
  assert.deepEqual([second.joined, joined], [false, 0]);
  socket!.say({ type: 'joined', channel: 'room:42', presence: [], position: '2-0-1', ref: asked[1]!.ref });
  await settle();
  assert.deepEqual([first.joined, second.joined, joined], [false, true, 1]);

  // Left and entered again at once (React's strict mode, another page of the app): nothing to tell the backend.
  const before = typesOf(socket!).length;
  second.leave();
  assert.equal(client.channel('room:42').joined, true);
  await settle();
  assert.deepEqual([typesOf(socket!).length, Socket.all.length], [before, 1]);
});

test('a channel the backend failed to open (its database was away): asked again', async () => {
  const client = connect({ auth: 'token', token: 'token' });
  let fails = true;
  Socket.answer = (socket, { type, channel, ref }) => {
    if (type === 'auth') socket.say({ type: 'ready', connection: '1' });
    if (type !== 'join') return;
    if (fails) socket.say({ type: 'error', code: 'internal_error', message: '', channel, ref });
    else socket.say({ type: 'joined', channel, presence: [], position: '1-0-1', ref });
  };
  const channel = client.channel('user');
  const errors: string[] = [];
  channel.onError((error) => errors.push(error.code));
  await settle();
  assert.deepEqual([channel.joined, errors], [false, ['internal_error']]);
  fails = false;
  await pass(5_000);
  assert.deepEqual([channel.joined, errors.length, Socket.all.length], [true, 1, 1]);
});

test('nobody logged in: the public channels, and the others after a login; after a logout, the public ones again', async () => {
  let user: string | null = null;
  Socket.answer = (socket, { type, token, channel, ref }) => {
    if (type === 'auth') {
      user = token ?? null;
      socket.say({ type: 'ready', user: user && { id: user }, connection: '1' });
    }
    if (type !== 'join') return;
    const isPublic = channel === 'scores';
    if (user || isPublic) socket.say({ type: 'joined', channel, presence: [], position: '1-0-1', ref, ...(isPublic && { public: true }) });
    else socket.say({ type: 'error', code: 'unauthorized', message: 'Log in', channel, ref });
  };
  const app = connect({ auth: 'token' });
  const [scores, room] = [app.channel('scores'), app.channel('room:42')];
  const errors: string[] = [];
  for (const channel of [scores, room]) channel.onError(({ status, code }) => errors.push(`${channel.name} ${status} ${code}`));
  await settle();
  assert.deepEqual([scores.joined, room.joined, errors.splice(0)], [true, false, ['room:42 401 unauthorized']]);

  app.token = 'ada';
  await settle();
  assert.deepEqual([scores.joined, room.joined, errors], [true, true, []]);

  app.token = null;
  await settle();
  assert.deepEqual([scores.joined, room.joined, errors.splice(0)], [true, false, ['room:42 401 unauthorized']]);
  assert.equal(Socket.all.length, 3);

  // Without a public channel, there is nothing to come back for.
  scores.leave();
  app.token = 'ada';
  await settle();
  app.token = null;
  await settle();
  assert.deepEqual([Socket.all.length, room.joined, errors], [4, false, []]);
});

test('a channel where the app only listens: told, and still in it', async () => {
  const channel = connect({ auth: 'cookie' }).channel('scores');
  const errors: unknown[] = [];
  channel.onError(({ status, code }) => errors.push([status, code]));
  await settle();
  channel.send('goal');
  Socket.all[0]!.say({ type: 'error', code: 'listen_only', message: 'You only listen in this channel', channel: 'scores' });
  await settle();
  assert.deepEqual([errors, channel.joined], [[[403, 'listen_only']], true]);
});

test('two parts of an app that show themselves in the same channel: the last state, then the other one', async () => {
  const client = connect({ auth: 'token', token: 'token' });
  const [a, b] = [client.channel('room:42'), client.channel('room:42')];
  await settle();
  const [socket] = Socket.all;
  const shown = () => socket!.received.filter(({ type }) => type.endsWith('track')).map(({ type, state }) => state ?? type);
  a.track('a');
  b.track('b');
  b.leave();
  a.untrack();
  assert.deepEqual(shown(), ['a', 'b', 'a', 'untrack']);
});

test('what an app shows: kept after a lost connection, never shown of another user', async () => {
  let user = 'ada';
  Socket.answer = (socket, { type, channel, ref }) => {
    if (type === 'auth') socket.say({ type: 'ready', user: { id: user }, connection: '1' });
    if (type === 'join') socket.say({ type: 'joined', channel, presence: [], position: '1-0-1', ref });
  };
  const app = connect({ auth: 'token', token: 'ada' });
  const channel = app.channel('room:42');
  const shown = async () => {
    await settle();
    return Socket.all.at(-1)!.received.filter(({ type }) => type === 'track').map(({ state }) => state);
  };
  const login = (name: string) => {
    user = name;
    app.token = `${name}-${Socket.all.length}`;
  };
  channel.track('Ada');
  login('bob'); // before Ada's connection is ready
  assert.deepEqual(await shown(), []);

  channel.track('Bob');
  assert.deepEqual(await shown(), ['Bob']);
  Socket.all.at(-1)!.drop(1006);
  await settle();
  await pass(1000);
  assert.deepEqual(await shown(), ['Bob'], 'the same user, after a lost connection');

  login('ada');
  assert.deepEqual(await shown(), []);
  login('bob');
  channel.track('Bob again'); // before the connection is back
  assert.deepEqual(await shown(), ['Bob again']);

  // Logged in as another user in another tab, which this one learns when its connection comes back.
  user = 'ada';
  Socket.all.at(-1)!.drop(1006);
  await settle();
  await pass(1000);
  assert.deepEqual(await shown(), []);
});

test('a login in another tab: the channels refused to the user before are asked again', async () => {
  let user = 'ada';
  Socket.answer = (socket, { type, channel, ref }) => {
    if (type === 'auth') socket.say({ type: 'ready', user: { id: user }, connection: '1' });
    if (type !== 'join') return;
    if (user === 'bob') socket.say({ type: 'joined', channel, presence: [], position: '1-0-1', ref });
    else socket.say({ type: 'error', code: 'channel_forbidden', message: 'No', channel, ref });
  };
  const channel = connect({ auth: 'cookie' }).channel('agents');
  const comesBack = async () => {
    Socket.all.at(-1)!.drop(1006);
    await settle();
    await pass(1000);
  };
  await settle();
  await comesBack();
  assert.deepEqual([channel.joined, typesOf(Socket.all.at(-1)!)], [false, ['auth']], 'the same user: refused once is enough');

  user = 'bob';
  await comesBack();
  assert.equal(channel.joined, true);
});

test('track in onJoined: shown once each time the channel is joined, and again when the app asks', async () => {
  const channel = connect({ auth: 'token', token: 'token' }).channel('room:42');
  const tracks = () => typesOf(Socket.all.at(-1)!).filter((type) => type === 'track').length;
  channel.onJoined(() => channel.track({ name: 'Ada' }));
  await settle();
  assert.equal(tracks(), 1);

  Socket.all[0]!.drop(1006);
  await settle();
  await pass(1000);
  assert.deepEqual([Socket.all.length, tracks()], [2, 1]);

  // What the backend shows for it may have changed (presenceState).
  channel.track({ name: 'Ada' });
  assert.equal(tracks(), 2);
});

test('joined again (the backend had missed changes): the members anew, and nothing else', async () => {
  const channel = connect({ auth: 'token', token: 'token' }).channel('room:lobby');
  let joined = 0;
  channel.onJoined(() => joined++);
  channel.track({ name: 'Ada' });
  await settle();
  const [socket] = Socket.all;
  const ada = { key: '1', user: 'ada', state: { name: 'Ada' } };
  socket!.say({ type: 'presence', channel: 'room:lobby', joins: [ada, { key: '2', user: 'bob', state: {} }], leaves: [] });
  await settle();
  assert.equal(channel.members.length, 2);
  const changes: unknown[] = [];
  channel.onMembers((members) => changes.push(members));
  socket!.say({ type: 'joined', channel: 'room:lobby', presence: [ada] });
  await settle();
  assert.deepEqual(changes, [[{ ...ada, me: true }]]);
  assert.equal(joined, 1);
  assert.deepEqual(socket!.received.map((message) => message.type), ['auth', 'join', 'track']);
});

/** External mode in a tab already logged in: a login server whose tokens last 5 minutes, and a backend that checks them. */
async function external() {
  const accessToken = (jti: string) => `e30.${btoa(JSON.stringify({ sub: 'ada', jti }))}.signature`;
  Object.assign(globalThis, { location: { origin: 'https://shop.example.com', search: '' } });
  browserStorage();
  localStorage.setItem(
    SAVED_TOKENS,
    JSON.stringify({ accessToken: accessToken('old'), refreshToken: 'refresh', expiresAt: 0 }),
  );
  const login = { up: true };
  const expiry = new Map<string | null, number>();
  const valid = (token: string | null) => (expiry.get(token) ?? 0) > Date.now();
  Socket.answer = (socket, { type, channel, token, ref }) => {
    if (type === 'auth' && valid(token)) socket.say({ type: 'ready', connection: '1' });
    if (type === 'auth' && !valid(token)) socket.drop(4401);
    if (type === 'join') socket.say({ type: 'joined', channel, presence: [], position: '1-0-1', ref });
  };
  connect(
    { auth: 'external' },
    {
      [`${API}/api/auth/config`]: () => ({ mode: 'external', issuer: LOGIN, clientId: 'shop', audience: 'shop' }),
      [`${LOGIN}/.well-known/openid-configuration`]: () => ({ token_endpoint: `${LOGIN}/token` }),
      [`${LOGIN}/token`]: async () => {
        for (let i = 0; i < 5; i++) await turn(); // longer than a socket takes to open
        if (!login.up) throw new TypeError('fetch failed');
        const token = accessToken(`${expiry.size + 1}`);
        expiry.set(token, Date.now() + 300_000);
        return { access_token: token, refresh_token: 'next', expires_in: 300 };
      },
    },
  );
  const channel = client.channel('room:lobby');
  channel.track('here');
  await client.external!.loginError(); // the page's login is settled
  const errors: string[] = [];
  channel.onError((error) => errors.push(error.code));
  await settle();
  assert.deepEqual([channel.joined, errors], [true, []]);
  return { login, errors, channel };
}

test('external mode: what the app shows while its page loads is shown once logged in', async () => {
  await external();
  assert.deepEqual(Socket.all.at(-1)!.received.filter(({ type }) => type === 'track').map(({ state }) => state), ['here']);
});

test('external mode, after a sleep longer than the token: the socket logs in with a new one', async () => {
  const { errors, channel } = await external();
  const sockets = Socket.all.length;
  sleep(3_600_000);
  Socket.all.at(-1)!.drop(1006);
  await settle();
  assert.equal(channel.joined, false);
  await pass(1_000);
  assert.deepEqual([Socket.all.length, channel.joined, errors], [sockets + 1, true, []]);
});

test('external mode, the login server away when the token expires: the connection opens again with the next one, where it was', async () => {
  const { login, errors, channel } = await external();
  login.up = false;
  sleep(3_600_000);
  Socket.all.at(-1)!.drop(4401); // as the backend does at the token's expiry
  await pass(2_000);
  assert.deepEqual([channel.joined, errors], [false, ['unauthorized']]);

  login.up = true;
  await pass(10_000);
  assert.deepEqual([channel.joined, errors.length], [true, 1]);
  assert.equal(Socket.all.at(-1)!.received.find((message) => message.type === 'join').position, '1-0-1');
});
