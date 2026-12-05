import { expect, test } from '@playwright/test';
import {
  createClient,
  type RealtimeEvent,
  UnobaseClient,
  UnobaseError,
} from '@unobase/client';
import type { DemoFunctions } from '../../../frontend/src/app/api-types';
import { baseURL, PASSWORD, uniqueEmail } from '../helpers';

/**
 * The TypeScript client's realtime API (client.realtime, docs/realtime.md) against the real backend, in Node (token
 * mode): one stream for all channels, events as they happen, reconnect and resume, errors, logout.
 */

const clients: UnobaseClient<DemoFunctions>[] = [];
test.afterEach(() => {
  clients.splice(0).forEach((c) => c.realtime.close());
});

async function loggedIn(
  fetchFn?: typeof fetch,
): Promise<UnobaseClient<DemoFunctions>> {
  const client = createClient<DemoFunctions>({
    baseUrl: baseURL(),
    fetch: fetchFn,
  });
  clients.push(client);
  await client.auth.signup(uniqueEmail(), PASSWORD);
  return client;
}

/** Collects the events received, and waits for some. */
function collect(
  client: UnobaseClient<DemoFunctions>,
  channel: string,
  event = '*',
) {
  const received: RealtimeEvent<any>[] = [];
  client.realtime.on(channel, event, (e) => received.push(e));
  return {
    received,
    async waitFor(
      count: number,
      timeoutMs = 8000,
    ): Promise<RealtimeEvent<any>[]> {
      await expect
        .poll(() => received.length, { timeout: timeoutMs })
        .toBeGreaterThanOrEqual(count);
      return received;
    },
  };
}

const ready = (client: UnobaseClient<DemoFunctions>) =>
  new Promise<void>((resolve) => {
    const remove = client.realtime.onReady(() => {
      remove();
      resolve();
    });
  });

test('events arrive on the user channel; handlers filter by event name', async () => {
  const client = await loggedIn();
  const all = collect(client, 'user');
  const created = collect(client, 'user', 'project_created');
  await ready(client);
  expect(client.realtime.connected).toBe(true);

  const project = await client.rpc('create_project', { project_name: 'Live' });
  await client.rpc('delete_project', { project_id: project.id });

  const events = await all.waitFor(2);
  expect(events.map((e) => e.event)).toEqual([
    'project_created',
    'project_deleted',
  ]);
  expect(events[0]).toEqual({
    channel: 'user',
    event: 'project_created',
    payload: { id: project.id },
  });
  expect(created.received.map((e) => e.event)).toEqual(['project_created']);
});

test('several channels share one stream', async () => {
  const client = await loggedIn();
  const project = await client.rpc('create_project', {
    project_name: 'Watched',
  });
  const requests: string[] = [];
  const counting = createClient<DemoFunctions>({
    baseUrl: baseURL(),
    token: client.token,
    fetch: (input, init) => {
      if (String(input).includes('/realtime/')) requests.push(String(input));
      return fetch(input, init);
    },
  });
  clients.push(counting);
  const user = collect(counting, 'user');
  const watched = collect(counting, `project:${project.id}`);
  await ready(counting);
  expect(requests).toHaveLength(1);
  expect(decodeURIComponent(requests[0]!)).toContain(
    `channels=user,project:${project.id}`,
  );

  await client.rpc('delete_project', { project_id: project.id });
  expect((await user.waitFor(1))[0]!.event).toBe('project_deleted');
  expect((await watched.waitFor(1))[0]).toEqual({
    channel: `project:${project.id}`,
    event: 'project_deleted',
    payload: { id: project.id },
  });
});

test('after a dropped connection, it reconnects and replays what was missed', async () => {
  // A fetch whose realtime streams can be cut, like a network drop.
  const cuts: (() => void)[] = [];
  const cuttable: typeof fetch = async (input, init) => {
    const response = await fetch(input, init);
    if (!String(input).includes('/realtime/') || !response.body)
      return response;
    const reader = response.body.getReader();
    let cut!: () => void;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        cut = () => {
          controller.error(new TypeError('network error'));
          void reader.cancel().catch(() => undefined);
        };
        void (async () => {
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) return controller.close();
              controller.enqueue(value);
            }
          } catch {
            // cut
          }
        })();
      },
    });
    cuts.push(() => cut());
    return new Response(body, {
      status: response.status,
      headers: response.headers,
    });
  };

  const client = await loggedIn(cuttable);
  const events = collect(client, 'user');
  await ready(client);

  cuts.at(-1)!(); // the connection drops…
  const missed = await client.rpc('create_project', {
    project_name: 'While away',
  }); // …an event is published…
  // …the client reconnects with Last-Event-ID (after about a second) and the event is replayed.
  const received = await events.waitFor(1);
  expect(received[0]!.payload).toEqual({ id: missed.id });
  expect(cuts.length).toBe(2);
});

test('a refused channel stops the stream with an error, without retrying', async () => {
  const client = await loggedIn();
  const errors: UnobaseError[] = [];
  client.realtime.onError((e) => errors.push(e));
  client.realtime.on('room:general', '*', () => undefined);
  await expect.poll(() => errors.length).toBe(1);
  expect(errors[0]!.status).toBe(403);
  expect(errors[0]!.code).toBe('channel_forbidden');
  expect(client.realtime.connected).toBe(false);
});

test('logout closes the stream; logging in again reopens it', async () => {
  const email = uniqueEmail();
  const client = createClient<DemoFunctions>({ baseUrl: baseURL() });
  clients.push(client);
  await client.auth.signup(email, PASSWORD);
  const events = collect(client, 'user');
  await ready(client);

  await client.auth.logout();
  expect(client.realtime.connected).toBe(false);

  const again = ready(client);
  await client.auth.login(email, PASSWORD);
  await again;
  await client.rpc('create_project', { project_name: 'After login' });
  expect((await events.waitFor(1))[0]!.event).toBe('project_created');
});

test('removing the last handler closes the stream', async () => {
  const client = await loggedIn();
  const remove = client.realtime.on('user', '*', () => undefined);
  await ready(client);
  remove();
  await expect.poll(() => client.realtime.connected).toBe(false);
});
