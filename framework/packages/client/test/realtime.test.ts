/**
 * The client's realtime connections when something goes wrong (docs/features/realtime.md, "Client"): a dead connection, a
 * handler that throws, a token that expired. With a made-up backend and login server, and a made-up time.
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

/** An events stream, as the backend has it. */
interface Stream {
  lastEventId: string | null;
  token: string | null;
  open: boolean;
  send(text: string): Promise<void>;
  end(): Promise<void>;
}

/** A live channels' socket, as the backend has it. It opens by itself. */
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

let streams: Stream[];
let client: ReturnType<typeof createClient>;

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  streams = [];
  Socket.all = [];
  Socket.answer = (socket, { type, channel }) => {
    if (type === 'auth') socket.say({ type: 'ready', connection: '1' });
    if (type === 'join') socket.say({ type: 'joined', channel, presence: [] });
  };
});

afterEach(async () => {
  client.realtime.close();
  await client.external?.logout().catch(() => undefined); // its timer
  mock.timers.reset();
});

/** A client of a backend that answers the events stream with `status`, or not at all, and the rest from `answers`. */
function connect(
  options: ClientOptions,
  { status = () => 200, answers = {} }: { status?: (token: string | null) => number | null; answers?: Record<string, () => unknown> } = {},
) {
  client = createClient({
    backendUrl: API,
    WebSocket: Socket,
    ...options,
    fetch: async (input, init) => {
      const url = String(input);
      if (!url.includes('/api/realtime/events')) return Response.json((await answers[url]?.()) ?? null);
      const headers = new Headers(init?.headers);
      const token = headers.get('authorization')?.replace('Bearer ', '') ?? null;
      const encoder = new TextEncoder();
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const stream: Stream = {
        lastEventId: headers.get('last-event-id'),
        token,
        open: true,
        send: async (text) => {
          controller.enqueue(encoder.encode(text));
          await settle();
        },
        end: async () => {
          controller.close();
          await settle();
        },
      };
      streams.push(stream);
      init?.signal?.addEventListener('abort', () => (stream.open = false));
      const code = status(token);
      if (code === null) return new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)));
      if (code !== 200) return Response.json({ error: 'unauthorized', message: 'Not logged in' }, { status: code });
      return new Response(new ReadableStream<Uint8Array>({ start: (ctl) => void (controller = ctl) }));
    },
  });
  return client;
}

const event = (id: string, name: string) =>
  `event: event\ndata: ${JSON.stringify({ channel: 'user', event: name, payload: null })}\nid: ${id}\n\n`;

test('an events stream gone silent is replaced, from its last position; one that gets the pings stays', async () => {
  let answered = true;
  const received: string[] = [];
  connect({ auth: 'cookie' }, { status: () => (answered ? 200 : null) }).realtime.on('user', '*', (e) => received.push(e.event));
  await settle();
  await streams[0]!.send('event: ready\nid: 1-0-1\ndata: {}\n\n');
  await streams[0]!.send(event('1-7-1', 'one'));
  for (let i = 0; i < 5; i++) {
    await pass(25_000);
    await streams[0]!.send(': ping\n\n');
  }
  assert.deepEqual([streams.length, streams[0]!.open], [1, true]);

  // Nothing anymore, not even an error: the connection is dead. Nor an answer to the next request.
  answered = false;
  await pass(60_000);
  await pass(1_000);
  assert.deepEqual([streams.length, streams[0]!.open, streams[1]!.lastEventId], [2, false, '1-7-1']);

  answered = true;
  await pass(60_000);
  await pass(2_000);
  assert.deepEqual([streams.length, streams[1]!.open, streams[2]!.lastEventId], [3, false, '1-7-1']);
  await streams[2]!.send(event('1-8-1', 'two'));
  assert.deepEqual(received, ['one', 'two']);
});

test('a handler that throws: its error is logged, the other handlers get the event, the connections stay', async () => {
  const log = mock.method(console, 'error', () => {});
  try {
    const { realtime } = connect({ auth: 'token', token: 'token' });
    const calls: string[] = [];
    /** Two handlers of the same thing: the first one throws. */
    const both = (add: (handler: () => void) => unknown, name: string) => {
      add(() => {
        throw new Error(name);
      });
      add(() => void calls.push(name));
    };
    both((handler) => realtime.on('user', 'created', handler), 'event');
    both((handler) => realtime.onReady(handler), 'ready');
    both((handler) => realtime.onResync(handler), 'resync');
    both((handler) => realtime.onError(handler), 'error');
    const room = realtime.channel('room:lobby');
    both((handler) => room.onPresence(handler), 'presence');
    both((handler) => room.onJoined(handler), 'joined');
    both((handler) => room.on('typing', handler), 'live');
    both((handler) => room.onError(handler), 'live error');
    await settle();
    await streams[0]!.send(`event: resync\ndata: {}\n\nevent: ready\nid: 1-0-1\ndata: {}\n\n${event('1-7-1', 'created')}`);
    const [socket] = Socket.all;
    socket!.say({ type: 'broadcast', channel: 'room:lobby', event: 'typing', payload: null, from: '2' });
    socket!.say({ type: 'error', code: 'rate_limited', message: '', channel: 'room:lobby' });
    socket!.say({ type: 'error', code: 'rate_limited', message: '' });
    await settle();

    const all = ['error', 'event', 'joined', 'live', 'live error', 'presence', 'ready', 'resync'];
    assert.deepEqual(calls.sort(), all);
    assert.deepEqual(log.mock.calls.map((call) => (call.arguments[1] as Error).message).sort(), all);
    await pass(10_000);
    assert.deepEqual([streams.length, streams[0]!.open, Socket.all.length, realtime.socketConnected], [1, true, 1, true]);
  } finally {
    log.mock.restore();
  }
});

test('joined again (the backend had missed changes): the members anew, and nothing else', async () => {
  const { realtime } = connect({ auth: 'token', token: 'token' });
  const room = realtime.channel('room:lobby');
  let joined = 0;
  room.onJoined(() => joined++);
  room.track({ name: 'Ada' });
  await settle();
  const [socket] = Socket.all;
  const ada = { key: '1', user: 'ada', state: { name: 'Ada' } };
  socket!.say({ type: 'presence', channel: 'room:lobby', joins: [ada, { key: '2', user: 'bob', state: {} }], leaves: [] });
  await settle();
  assert.equal(room.presence.length, 2);
  const changes: unknown[] = [];
  room.onPresence((members, change) => changes.push([members, change.leaves]));
  socket!.say({ type: 'joined', channel: 'room:lobby', presence: [ada] });
  await settle();
  assert.deepEqual(room.presence, [ada]);
  assert.equal(changes.length, 1);
  assert.equal(joined, 1);
  assert.deepEqual(socket!.received.map((message) => message.type), ['auth', 'join', 'track']);
});

/** External mode in a tab already logged in: a login server whose tokens last 5 minutes, and a backend that checks them. */
async function external() {
  Object.assign(globalThis, { location: { origin: 'https://shop.example.com', search: '' } });
  browserStorage();
  localStorage.setItem(
    SAVED_TOKENS,
    JSON.stringify({ accessToken: 'old', refreshToken: 'refresh', expiresAt: 0 }),
  );
  const login = { up: true };
  const expiry = new Map<string | null, number>();
  const valid = (token: string | null) => (expiry.get(token) ?? 0) > Date.now();
  Socket.answer = (socket, { type, channel, token }) => {
    if (type === 'auth' && valid(token)) socket.say({ type: 'ready', connection: '1' });
    if (type === 'auth' && !valid(token)) socket.drop(4401);
    if (type === 'join') socket.say({ type: 'joined', channel, presence: [] });
  };
  connect(
    { auth: 'external' },
    {
      status: (token) => (valid(token) ? 200 : 401),
      answers: {
        [`${API}/api/auth/config`]: () => ({ mode: 'external', issuer: LOGIN, clientId: 'shop', audience: 'shop' }),
        [`${LOGIN}/.well-known/openid-configuration`]: () => ({ token_endpoint: `${LOGIN}/token` }),
        [`${LOGIN}/token`]: async () => {
          for (let i = 0; i < 5; i++) await turn(); // longer than a socket takes to open
          if (!login.up) throw new TypeError('fetch failed');
          const token = `token-${expiry.size + 1}`;
          expiry.set(token, Date.now() + 300_000);
          return { access_token: token, refresh_token: 'next', expires_in: 300 };
        },
      },
    },
  );
  const errors: string[] = [];
  client.realtime.onError((error) => errors.push(error.code));
  await client.external!.loginError(); // the page's login is settled
  client.realtime.on('user', '*', () => {});
  const room = client.realtime.channel('room:lobby');
  await settle();
  await streams.at(-1)!.send('event: ready\nid: 1-0-1\ndata: {}\n\n');
  assert.deepEqual([client.realtime.connected, room.joined, errors], [true, true, []]);
  return { login, errors, room };
}

test('external mode, after a sleep longer than the token: the socket logs in with a new one', async () => {
  const { errors, room } = await external();
  const sockets = Socket.all.length;
  sleep(3_600_000);
  Socket.all.at(-1)!.drop(1006);
  await settle();
  assert.equal(room.joined, false);
  await pass(1_000);
  assert.deepEqual([Socket.all.length, room.joined, errors], [sockets + 1, true, []]);
});

test('external mode, the login server away when the token expires: both connections open again with the next one', async () => {
  const { login, errors, room } = await external();
  login.up = false;
  sleep(3_600_000);
  Socket.all.at(-1)!.drop(4401); // as the backend does at the token's expiry
  await streams.at(-1)!.end();
  await pass(2_000);
  assert.deepEqual([client.realtime.connected, room.joined, errors], [false, false, ['unauthorized', 'unauthorized']]);

  login.up = true;
  await pass(10_000);
  assert.deepEqual([client.realtime.connected, room.joined, errors.length], [true, true, 2]);
  assert.equal(streams.at(-1)!.lastEventId, '1-0-1');
});
