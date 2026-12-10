import { expect, test } from '@playwright/test';
import {
  createClient,
  type LiveChannel,
  type LiveMessage,
  UnobaseClient,
  UnobaseError,
  type WebSocketFactory,
} from '@unobase/client';
import type { DemoFunctions } from '../../../frontend/src/app/api-types';
import { randomUUID } from 'node:crypto';
import { baseURL, PASSWORD, uniqueEmail } from '../helpers';

/**
 * Live channels over WebSocket through the TypeScript client (client.realtime.channel, docs/features/realtime.md) against the
 * real backend, in Node (token mode: the client logs in with an auth message): broadcast to the others, the user
 * channel, refused channels, reconnect, logout.
 */

const clients: UnobaseClient<DemoFunctions>[] = [];
test.afterEach(() => {
  clients.splice(0).forEach((c) => c.realtime.close());
});

async function loggedIn(
  options: { email?: string; WebSocket?: WebSocketFactory } = {},
): Promise<UnobaseClient<DemoFunctions>> {
  const client = createClient<DemoFunctions>({
    backendUrl: baseURL(),
    WebSocket: options.WebSocket,
  });
  clients.push(client);
  if (options.email) await client.auth.login(options.email, PASSWORD);
  else await client.auth.signup(uniqueEmail(), PASSWORD);
  return client;
}

/** The URL the client opens its socket at, with `location` set to `page` for the call (a browser), or none (Node). */
function socketUrlOf(backendUrl: string, page?: string): string {
  const urls: string[] = [];
  class Recorded {
    readonly readyState = 0;
    onopen = null;
    onmessage = null;
    onclose = null;
    onerror = null;
    constructor(url: string) {
      urls.push(url);
    }
    send(): void {}
    close(): void {}
  }
  const client = createClient({ backendUrl, auth: 'token', WebSocket: Recorded });
  if (page) Object.defineProperty(globalThis, 'location', { value: new URL(page), configurable: true });
  try {
    client.realtime.channel('room:lobby'); // opens the socket, synchronously
  } finally {
    if (page) delete (globalThis as { location?: unknown }).location;
    client.realtime.close();
  }
  return urls[0];
}

test('the socket URL: the backend URL with ws(s), relative ones resolved against the page', () => {
  expect(socketUrlOf('http://localhost:10101')).toBe('ws://localhost:10101/realtime/socket');
  expect(socketUrlOf('https://api.example.com/v1')).toBe('wss://api.example.com/v1/realtime/socket');
  // In a browser: the same origin, and a path behind a reverse proxy.
  expect(socketUrlOf('', 'https://app.example.com/projects/1')).toBe('wss://app.example.com/realtime/socket');
  expect(socketUrlOf('/api', 'https://app.example.com/projects/1')).toBe('wss://app.example.com/api/realtime/socket');
  expect(socketUrlOf('https://api.example.com', 'https://app.example.com/')).toBe('wss://api.example.com/realtime/socket');
  // In Node, a relative one can't be resolved.
  expect(() => socketUrlOf('/api')).toThrow(/absolute backendUrl is required/);
});

/** An event name of this test only: room:lobby is shared by the tests running in parallel. */
const unique = (name: string) => `${name}-${randomUUID().slice(0, 8)}`;

/** Joins and resolves once joined, collecting the broadcasts received with the given event names. */
async function join(client: UnobaseClient<DemoFunctions>, name: string, events: string[] = []) {
  const channel = client.realtime.channel(name);
  const received: LiveMessage<any>[] = [];
  for (const event of events) channel.on(event, (m) => received.push(m));
  if (!channel.joined) {
    await new Promise<void>((resolve) => {
      const remove = channel.onJoined(() => {
        remove();
        resolve();
      });
    });
  }
  return { channel, received };
}

test('a broadcast reaches the others in the channel, not the sender', async () => {
  const event = unique('message');
  const alice = await loggedIn();
  const bob = await loggedIn();
  const a = await join(alice, 'room:lobby', [event]);
  const b = await join(bob, 'room:lobby', [event]);
  const aliceId = (await alice.auth.me())!.id;

  expect(a.channel.broadcast(event, { text: 'hello' })).toBe(true);
  await expect.poll(() => b.received.length).toBe(1);
  expect(b.received[0]).toEqual({
    channel: 'room:lobby',
    event,
    payload: { text: 'hello' },
    from: aliceId,
  });
  await new Promise((r) => setTimeout(r, 300));
  expect(a.received).toEqual([]);
});

test("the user channel reaches the user's other devices", async () => {
  const email = uniqueEmail();
  const phone = createClient<DemoFunctions>({ backendUrl: baseURL() });
  clients.push(phone);
  await phone.auth.signup(email, PASSWORD);
  const laptop = await loggedIn({ email });

  const onPhone = await join(phone, 'user');
  const onLaptop = await join(laptop, 'user', ['theme']);
  onPhone.channel.broadcast('theme', { dark: true });
  await expect.poll(() => onLaptop.received.map((m) => m.event)).toEqual(['theme']);
});

test('a refused channel reports channel_forbidden (403) on the channel; others keep working', async () => {
  const client = await loggedIn();
  const errors: UnobaseError[] = [];
  const room: LiveChannel = client.realtime.channel('room:general');
  room.onError((e) => errors.push(e));
  await expect.poll(() => errors.length).toBe(1);
  expect(errors[0]!.status).toBe(403);
  expect(errors[0]!.code).toBe('channel_forbidden');
  expect(room.broadcast('x')).toBe(false);

  const lobby = await join(client, 'room:lobby');
  expect(lobby.channel.joined).toBe(true);
});

test('after the connection drops, it reconnects and joins its channels again', async () => {
  const sockets: WebSocket[] = [];
  class Tracked extends WebSocket {
    constructor(url: string) {
      super(url);
      sockets.push(this);
    }
  }
  const alice = await loggedIn({
    WebSocket: Tracked as unknown as WebSocketFactory,
  });
  const bob = await loggedIn();
  const event = unique('after');
  const a = await join(alice, 'room:lobby', [event]);
  const b = await join(bob, 'room:lobby');

  let joins = 0;
  a.channel.onJoined(() => joins++);
  sockets.at(-1)!.close(4000, 'test: dropped'); // like a network drop: anything but 4401 reconnects
  await expect.poll(() => joins, { timeout: 8000 }).toBe(1);
  expect(sockets.length).toBe(2);

  b.channel.broadcast(event, {});
  await expect.poll(() => a.received.map((m) => m.event)).toEqual([event]);
});

test('logout closes the socket; logging in again reconnects and joins again', async () => {
  const email = uniqueEmail();
  const client = createClient<DemoFunctions>({ backendUrl: baseURL() });
  clients.push(client);
  await client.auth.signup(email, PASSWORD);
  const { channel } = await join(client, 'room:lobby');
  expect(client.realtime.socketConnected).toBe(true);

  await client.auth.logout();
  expect(client.realtime.socketConnected).toBe(false);
  expect(channel.joined).toBe(false);

  const joined = new Promise<void>((resolve) => channel.onJoined(() => resolve()));
  await client.auth.login(email, PASSWORD);
  await joined;
  expect(client.realtime.socketConnected).toBe(true);
});

test('leaving the last channel closes the socket', async () => {
  const client = await loggedIn();
  const { channel } = await join(client, 'room:lobby');
  channel.leave();
  expect(client.realtime.socketConnected).toBe(false);
});

test('presence: members tracked in a channel, with their state; leaving removes them', async () => {
  // room:lobby is shared with tests running in parallel: look only at this test's members.
  const alice = await loggedIn();
  const bob = await loggedIn();
  const a = await join(alice, 'room:lobby');
  a.channel.track({ name: 'Alice' });
  const aliceKey = alice.realtime.connectionId!;
  await expect.poll(() => a.channel.presence.some((m) => m.key === aliceKey)).toBe(true);

  // Joining later: the members come with the join.
  const b = await join(bob, 'room:lobby');
  const bobKey = bob.realtime.connectionId!;
  expect(b.channel.presence.find((m) => m.key === aliceKey)).toEqual({
    key: aliceKey,
    user: (await alice.auth.me())!.id,
    state: { name: 'Alice' },
  });

  const seen: string[][] = [];
  a.channel.onPresence((members) => seen.push(members.map((m) => m.key)));
  b.channel.track({ name: 'Bob' });
  await expect.poll(() => a.channel.presence.find((m) => m.key === bobKey)?.state).toEqual({ name: 'Bob' });
  expect(seen.length).toBeGreaterThan(0);

  b.channel.leave();
  await expect.poll(() => a.channel.presence.some((m) => m.key === bobKey)).toBe(false);
  expect(b.channel.presence).toEqual([]);
});

test('presence: tracking is sent again after a reconnect', async () => {
  const sockets: WebSocket[] = [];
  class Tracked extends WebSocket {
    constructor(url: string) {
      super(url);
      sockets.push(this);
    }
  }
  const alice = await loggedIn({
    WebSocket: Tracked as unknown as WebSocketFactory,
  });
  const bob = await loggedIn();
  const a = await join(alice, 'room:lobby');
  a.channel.track({ name: 'Alice' });
  const b = await join(bob, 'room:lobby');
  const userId = (await alice.auth.me())!.id;
  const alicePresent = () => b.channel.presence.filter((m) => m.user === userId).length;
  await expect.poll(alicePresent).toBe(1);

  sockets.at(-1)!.close(4000, 'test: dropped');
  // Gone with the old connection, back with the new one (a new key).
  await expect
    .poll(() => alice.realtime.connectionId !== null && a.channel.joined, {
      timeout: 8000,
    })
    .toBe(true);
  await expect
    .poll(() => b.channel.presence.filter((m) => m.user === userId).map((m) => m.key))
    .toEqual([alice.realtime.connectionId]);
});
