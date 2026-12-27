import { randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';
import { createClient, type MembersChange, type Channel, type ChannelMessage, type UnobaseClient, type UnobaseError, type WebSocketFactory } from '@unobase/client';

import type { Database } from '../../../shared/types';
import { authClient, baseURL, loginWith, signupWith } from '../helpers';

/**
 * Channels with the TypeScript client (client.channel, docs/features/realtime.md) against the real backend, in Node (token mode):
 * one connection for every channel, what is saved and what isn't, coming back after a drop, who is there, errors, logout.
 */

const clients: UnobaseClient<Database>[] = [];
test.afterEach(() => {
  clients.splice(0).forEach((c) => c.realtime.close());
});

/** The connections it opened, to count and to cut. */
type Connected = UnobaseClient<Database> & { sockets: WebSocket[] };

async function loggedIn(email?: string): Promise<Connected> {
  const sockets: WebSocket[] = [];
  class Tracked extends WebSocket {
    constructor(url: string) {
      super(url);
      sockets.push(this);
    }
  }
  const client = createClient<Database>({ backendUrl: baseURL(), WebSocket: Tracked as unknown as WebSocketFactory });
  clients.push(client);
  if (email) await loginWith(client, email);
  else await signupWith(client);
  return Object.assign(client, { sockets });
}

const userId = async (client: UnobaseClient<Database>): Promise<string> =>
  (await authClient(client).getSession()).data!.user.id;

const emailOf = async (client: UnobaseClient<Database>): Promise<string> =>
  (await authClient(client).getSession()).data!.user.email;

/** An event name of this test only: room:lobby is shared by the tests running in parallel. */
const unique = (name: string) => `${name}-${randomUUID().slice(0, 8)}`;

const joined = (channel: Channel) => new Promise<void>((resolve) => channel.onJoined(resolve));

/** The names of what a channel gets from now on. */
function eventsOf(channel: Channel): string[] {
  const events: string[] = [];
  channel.on('*', (_payload, { event }) => events.push(event));
  return events;
}

test('one connection for every channel, with what is saved and what is not', async () => {
  const client = await loggedIn();
  const project = await client.rpc('create_project', { project_name: 'Watched' });
  const mine = client.channel('user');
  const watched = client.channel(`project:${project.id}`);
  const lobby = client.channel('room:lobby');
  const received: unknown[] = [];
  mine.on<{ id: string }>('project_deleted', ({ id }, { from }) => received.push([id, from]));
  // Never sent. Not project_created: it may still arrive, when another test's transaction was running at the join.
  mine.on('project_renamed', () => received.push('not this one'));
  const events = eventsOf(watched);
  await Promise.all([mine, watched, lobby].map(joined));
  expect([client.sockets.length, client.realtime.connected, mine.joined]).toEqual([1, true, true]);

  await client.rpc('delete_project', { project_id: project.id });
  // From the backend, to the channels it named.
  await expect.poll(() => received).toEqual([[project.id, null]]);
  await expect.poll(() => events).toEqual(['project_deleted']);

  // From another app, not saved, on the same connection.
  const theme = unique('theme');
  const message = new Promise<ChannelMessage>((resolve) => mine.on(theme, (_payload, m) => resolve(m)));
  const phone = await loggedIn((await authClient(client).getSession()).data!.user.email);
  const onPhone = phone.channel('user');
  await joined(onPhone);
  expect(onPhone.send(theme, { dark: true })).toBe(true);
  expect(await message).toEqual({ event: theme, payload: { dark: true }, from: await userId(client) });
  expect(client.sockets.length).toBe(1);
});

test('what an app sends reaches the others in the channel, not itself', async () => {
  const event = unique('message');
  const [alice, bob] = [await loggedIn(), await loggedIn()];
  const [a, b] = [alice.channel('room:lobby'), bob.channel('room:lobby')];
  const received: unknown[] = [];
  a.on(event, () => received.push('its own'));
  b.on(event, (payload, { from }) => received.push([payload, from]));
  expect(a.send(event), 'not joined yet').toBe(false);
  await Promise.all([joined(a), joined(b)]);

  a.send(event, { text: 'hello' });
  await expect.poll(() => received).toEqual([[{ text: 'hello' }, await userId(alice)]]);
  await new Promise((r) => setTimeout(r, 300));
  expect(received.length).toBe(1);
});

test('after a drop, it comes back by itself: what was saved meanwhile arrives, once', async () => {
  const client = await loggedIn();
  const channel = client.channel('user');
  const payloads: unknown[] = [];
  channel.on('project_created', (payload) => payloads.push(payload));
  let missed = false;
  channel.onResync(() => (missed = true));
  await joined(channel);
  const first = await client.rpc('create_project', { project_name: 'Before' });
  await expect.poll(() => payloads.length).toBe(1);

  client.sockets[0]!.close(4000, 'test: dropped');
  const second = await client.rpc('create_project', { project_name: 'While away' });
  await expect.poll(() => payloads, { timeout: 8000 }).toEqual([{ id: first.id }, { id: second.id }]);
  await expect.poll(() => channel.joined).toBe(true);
  expect([client.sockets.length, missed]).toEqual([2, false]);
});

test('a channel refused: channel_forbidden (403), for this channel only', async () => {
  const client = await loggedIn();
  const refused = client.channel('room:general');
  const lobby = client.channel('room:lobby');
  const errors: UnobaseError[] = [];
  refused.onError((e) => errors.push(e));
  lobby.onError((e) => errors.push(e));
  await joined(lobby);
  await expect.poll(() => errors.map((e) => [e.status, e.code])).toEqual([[403, 'channel_forbidden']]);
  expect([refused.joined, refused.send('x')]).toEqual([false, false]);
});

test('two parts of an app in the same channel: one leaves, the other stays; the last one closes the connection', async () => {
  const client = await loggedIn();
  const [list, badge] = [client.channel('user'), client.channel('user')];
  const [inList, inBadge] = [eventsOf(list), eventsOf(badge)];
  await Promise.all([joined(list), joined(badge)]);

  list.leave();
  expect([list.joined, badge.joined]).toEqual([false, true]);
  await client.rpc('create_project', { project_name: 'Live' });
  await expect.poll(() => inBadge).toEqual(['project_created']);
  expect(inList).toEqual([]);
  // One that comes later is told too that the channel is joined.
  const late = client.channel('user');
  await joined(late);

  badge.leave();
  late.leave();
  await expect.poll(() => client.realtime.connected).toBe(false);
  expect(client.sockets.length).toBe(1);
});

test('members: who is there, with what they show; me; and who left', async () => {
  // room:lobby is shared with tests running in parallel: look only at this test's members.
  const [alice, bob] = [await loggedIn(), await loggedIn()];
  const ids = [await userId(alice), await userId(bob)];
  // What the demo's backend shows (channels.ts): the account's email, not what the app says.
  const [aliceState, bobState] = [{ name: await emailOf(alice) }, { name: await emailOf(bob) }];
  const [a, b] = [alice.channel('room:lobby'), bob.channel('room:lobby')];
  const seen = (channel: Channel) =>
    channel.members
      .filter((m) => ids.includes(m.user))
      .map((m) => [m.user === ids[0] ? 'alice' : 'bob', m.me, m.state])
      .sort();
  a.track({ name: 'Not Alice' }); // before it is joined: shown once it is
  await expect.poll(() => seen(a)).toEqual([['alice', true, aliceState]]);
  await joined(b);
  expect(seen(b)).toEqual([['alice', false, aliceState]]);

  const changes: MembersChange<{ name: string }>[] = [];
  a.onMembers<{ name: string }>((_members, change) => changes.push(change));
  b.track();
  await expect.poll(() => seen(a)).toEqual([['alice', true, aliceState], ['bob', false, bobState]]);
  b.leave();
  await expect.poll(() => seen(a)).toEqual([['alice', true, aliceState]]);
  expect(changes.flatMap((c) => c.leaves).find((m) => m.user === ids[1])?.state).toEqual(bobState);
  expect(b.members).toEqual([]);

  // Shown again after a drop, once.
  const viewer = bob.channel('room:lobby');
  await expect.poll(() => seen(viewer)).toEqual([['alice', false, aliceState]]);
  alice.sockets.at(-1)!.close(4000, 'test: dropped');
  await expect.poll(() => seen(viewer)).toEqual([]);
  await expect.poll(() => seen(viewer), { timeout: 8000 }).toEqual([['alice', false, aliceState]]);
});

test('logout closes the connection; logging in again opens it, for the same channels', async () => {
  const client = await loggedIn();
  const { email } = (await authClient(client).getSession()).data!.user;
  const channel = client.channel('user');
  const events = eventsOf(channel);
  await joined(channel);

  await authClient(client).signOut();
  expect([client.realtime.connected, channel.joined]).toEqual([false, false]);

  const other = await loggedIn(email);
  await other.rpc('create_project', { project_name: 'Logged out' });
  await loginWith(client, email);
  await expect.poll(() => channel.joined).toBe(true);
  // From this login on: not what came before it.
  await other.rpc('delete_project', { project_id: (await other.rpc('list_my_projects', {}))[0]!.id });
  await expect.poll(() => events).toEqual(['project_deleted']);
});
