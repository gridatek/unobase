/**
 * Realtime events over SSE (docs/features/realtime.md, step 2) on a real server, PostgreSQL migrated by Flyway with the demo's
 * db/ folder: delivery, channels and their authorization, resume, resync, order with a slow transaction, logout,
 * retention, and two servers on one database. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { get, type IncomingMessage } from 'node:http';
import { after, before, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

const PASSWORD = 'correct-horse-battery';

let database: Database;
let server: RunningServer;
let other: RunningServer;

before(async () => {
  database = await startDatabase();
  server = await start({ env: database.env() });
  // A second instance on the same database: any instance delivers any event.
  other = await start({ env: database.env() });
});

after(async () => {
  await server?.close();
  await other?.close();
  await database?.stop();
});

interface Message {
  event: string;
  id?: string;
  data: any;
}

/** A minimal SSE reader over fetch (the client in framework/packages/client has the full one). */
class Stream {
  readonly #reader: ReadableStreamDefaultReader<Uint8Array>;
  readonly #decoder = new TextDecoder();
  readonly #abort: AbortController;
  #buffer = '';
  /** A read that outlived a timeout: the next call waits for it, so no chunk is lost. */
  #pending: ReturnType<ReadableStreamDefaultReader<Uint8Array>['read']> | undefined;
  closed = false;

  constructor(body: ReadableStream<Uint8Array>, abort: AbortController) {
    this.#reader = body.getReader();
    this.#abort = abort;
  }

  /** The next message (comments and `retry:` skipped); rejects after `timeoutMs`, null when the stream ends. */
  async next(timeoutMs = 5000): Promise<Message | null> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const end = this.#buffer.indexOf('\n\n');
      if (end >= 0) {
        const block = this.#buffer.slice(0, end);
        this.#buffer = this.#buffer.slice(end + 2);
        const fields: Record<string, string> = {};
        for (const line of block.split('\n')) {
          if (line.startsWith(':')) continue;
          const colon = line.indexOf(':');
          const name = line.slice(0, colon);
          const value = line.slice(colon + 1).replace(/^ /, '');
          fields[name] = fields[name] === undefined ? value : `${fields[name]}\n${value}`;
        }
        if (fields['data'] === undefined) continue; // comment or retry only
        return {
          event: fields['event'] ?? 'message',
          id: fields['id'],
          data: JSON.parse(fields['data']),
        };
      }
      const left = deadline - Date.now();
      if (left <= 0) throw new Error('timeout waiting for an SSE message');
      let timer!: NodeJS.Timeout;
      const read = (this.#pending ??= this.#reader.read());
      const chunk = await Promise.race([
        read,
        new Promise<never>(
          (_, reject) => (timer = setTimeout(() => reject(new Error('timeout waiting for an SSE message')), left)),
        ),
      ]).finally(() => clearTimeout(timer));
      this.#pending = undefined;
      if (chunk.done) {
        this.closed = true;
        return null;
      }
      this.#buffer += this.#decoder.decode(chunk.value, { stream: true });
    }
  }

  /** Asserts that nothing arrives for `ms`. */
  async quiet(ms = 700): Promise<void> {
    const message = await this.next(ms).catch((e: Error) => {
      if (e.message.startsWith('timeout')) return 'quiet' as const;
      throw e;
    });
    assert.equal(message, 'quiet', `unexpected message: ${JSON.stringify(message)}`);
  }

  close(): void {
    this.#abort.abort();
  }
}

class User {
  readonly id: string;
  readonly token: string;

  constructor(id: string, token: string) {
    this.id = id;
    this.token = token;
  }

  static async signup(on: RunningServer = server): Promise<User> {
    const response = await fetch(`http://localhost:${on.port}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: `user-${randomUUID()}@example.com`,
        password: PASSWORD,
        name: '',
      }),
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      user: { id: string };
      token: string;
    };
    return new User(body.user.id, body.token);
  }

  async rpc(name: string, args: object, on: RunningServer = server): Promise<any> {
    const response = await fetch(`http://localhost:${on.port}/api/rpc/${name}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.token}`,
      },
      body: JSON.stringify(args),
    });
    assert.ok(response.ok, `${name}: ${response.status}`);
    const text = await response.text();
    return text ? JSON.parse(text) : undefined;
  }

  /** Opens `/api/realtime/events`; returns the response for a status other than 200. */
  async stream(
    options: {
      channels?: string;
      lastEventId?: string;
      on?: RunningServer;
    } = {},
  ): Promise<Stream | Response> {
    const abort = new AbortController();
    const query = options.channels === undefined ? '' : `?channels=${encodeURIComponent(options.channels)}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      Accept: 'text/event-stream',
    };
    if (options.lastEventId !== undefined) headers['Last-Event-ID'] = options.lastEventId;
    const response = await fetch(`http://localhost:${(options.on ?? server).port}/api/realtime/events${query}`, {
      headers,
      signal: abort.signal,
    });
    if (response.status !== 200) return response;
    assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/);
    return new Stream(response.body!, abort);
  }

  /** A stream that answered 200, after its `ready` message. */
  async ready(
    options: {
      channels?: string;
      lastEventId?: string;
      on?: RunningServer;
    } = {},
  ) {
    const stream = await this.stream(options);
    assert.ok(stream instanceof Stream, `status ${(stream as Response).status}`);
    const messages: Message[] = [];
    for (;;) {
      const message = await stream.next();
      assert.ok(message, 'stream ended before ready');
      if (message.event === 'ready') return { stream, ready: message, before: messages };
      messages.push(message);
    }
  }
}

const streams: Stream[] = [];
const track = <T extends { stream: Stream }>(result: T): T => {
  streams.push(result.stream);
  return result;
};
after(() => streams.forEach((s) => s.close()));

test('a project created by its owner arrives on their user channel', async () => {
  const alice = await User.signup();
  const { stream, ready } = track(await alice.ready());
  assert.deepEqual(ready.data, { channels: ['user'] });
  assert.match(ready.id!, /^\d+-0-\d+$/, 'a fresh stream starts at (xmin, 0)');

  const project = await alice.rpc('create_project', { project_name: 'Live' });
  const message = await stream.next();
  assert.equal(message?.event, 'event');
  assert.deepEqual(message?.data, {
    channel: 'user',
    event: 'project_created',
    payload: { id: project.id },
  });
  assert.match(message!.id!, /^\d+-\d+-\d+$/);
});

test("other users' events never arrive", async () => {
  const alice = await User.signup();
  const bob = await User.signup();
  const { stream } = track(await bob.ready());
  await alice.rpc('create_project', { project_name: 'Not for Bob' });
  await stream.quiet();
});

test('project channels: allowed by ub.realtime_authorize, refused otherwise', async () => {
  const alice = await User.signup();
  const bob = await User.signup();
  const project = await alice.rpc('create_project', {
    project_name: 'Shared?',
  });

  const { stream, ready } = track(await alice.ready({ channels: `user,project:${project.id}` }));
  assert.deepEqual(ready.data, { channels: ['user', `project:${project.id}`] });

  for (const channels of [`project:${project.id}`, `user:${alice.id}`, 'room:general']) {
    const refused = (await bob.stream({ channels })) as Response;
    assert.equal(refused.status, 403, channels);
    assert.deepEqual(await refused.json(), {
      error: 'channel_forbidden',
      message: 'Not allowed to subscribe to one of these channels',
    });
  }
  const invalid = (await alice.stream({ channels: 'bad channel' })) as Response;
  assert.equal(invalid.status, 400);
  assert.equal(((await invalid.json()) as { error: string }).error, 'invalid_channel');

  // Deleting: one event per channel, in order, with the channel names the client used.
  await alice.rpc('delete_project', { project_id: project.id });
  const first = await stream.next();
  const second = await stream.next();
  assert.deepEqual(
    [first?.data, second?.data],
    [
      {
        channel: 'user',
        event: 'project_deleted',
        payload: { id: project.id },
      },
      {
        channel: `project:${project.id}`,
        event: 'project_deleted',
        payload: { id: project.id },
      },
    ],
  );
});

test('channels: the user one by default, each once', async () => {
  const alice = await User.signup();
  const project = await alice.rpc('create_project', { project_name: 'Channels' });
  for (const [channels, expected] of [
    [undefined, ['user']],
    ['', ['user']],
    [`user, project:${project.id},user`, ['user', `project:${project.id}`]],
  ] as const) {
    const { ready } = track(await alice.ready({ channels }));
    assert.deepEqual(ready.data, { channels: expected }, String(channels));
  }
});

test('channel names: the same rule as ub.publish, at most 20 in a stream', async () => {
  const alice = await User.signup();
  /** 403: a valid name, not hers to read. */
  const answer = async (channels: string) => {
    const refused = (await alice.stream({ channels })) as Response;
    return `${refused.status} ${((await refused.json()) as { error: string }).error}`;
  };
  const valid = ['room:general.v2', 'a_b-C:1:2', 'x'.repeat(200)];
  const invalid = ['bad channel', 'a:', ':a', 'a::b', 'a.b', 'é', 'x'.repeat(201)];
  for (const name of [...valid, ...invalid]) {
    const ok = valid.includes(name);
    const where = name.slice(0, 40);
    assert.equal(await answer(name), ok ? '403 channel_forbidden' : '400 invalid_channel', where);
    const published = database.owner`SELECT ub.publish(${name}, 'e')`.then(
      () => true,
      (e: { code?: string }) => {
        assert.equal(e.code, '22023', where);
        return false;
      },
    );
    assert.equal(await published, ok, `${where}, in SQL`);
  }
  assert.equal(await answer('a,,b'), '400 invalid_channel');
  const several = (count: number) => Array.from({ length: count }, (_, i) => `c${i}`).join(',');
  assert.equal(await answer(several(20)), '403 channel_forbidden');
  assert.equal(await answer(several(21)), '400 invalid_channel');
});

test('not logged in: 401', async () => {
  const response = await fetch(`http://localhost:${server.port}/api/realtime/events`);
  assert.equal(response.status, 401);
});

test('Last-Event-ID resumes: missed events are replayed, then ready, then live', async () => {
  const alice = await User.signup();
  const { stream, ready } = await alice.ready();
  stream.close();

  const missed = [];
  for (const name of ['One', 'Two', 'Three']) {
    missed.push((await alice.rpc('create_project', { project_name: name })).id);
  }
  // Resumed on the other instance: positions are the database's, not an instance's.
  const resumed = track(await alice.ready({ lastEventId: ready.id!, on: other }));
  assert.deepEqual(
    resumed.before.map((m) => m.data.payload.id),
    missed,
  );
  assert.equal(
    resumed.ready.id!.split('-').slice(0, 2).join('-'),
    resumed.before[2]!.id!.split('-').slice(0, 2).join('-'),
  );

  const live = await alice.rpc('create_project', { project_name: 'Four' });
  const last = await resumed.stream.next();
  assert.equal(last?.data.payload.id, live.id);

  // Resuming from the last event received: nothing is sent twice.
  const again = track(await alice.ready({ lastEventId: last!.id! }));
  assert.deepEqual(again.before, []);
});

test('an invalid or too old Last-Event-ID: resync, then live from now', async () => {
  const alice = await User.signup();
  for (const lastEventId of ['garbage', `1-1-${Math.floor(Date.now() / 1000) - 25 * 3600}`]) {
    const { before, ready } = track(await alice.ready({ lastEventId }));
    assert.deepEqual(
      before.map((m) => m.event),
      ['resync'],
      lastEventId,
    );
    assert.match(ready.id!, /^\d+-0-\d+$/);
  }
});

test("a position ahead of the database (moved to another server, or restored): resync, then live from now", async () => {
  const alice = await User.signup();
  const ahead = (await server.realtime.xmin()) + 1_000_000n;
  const { before, ready, stream } = track(await alice.ready({ lastEventId: `${ahead}-5-${Math.floor(Date.now() / 1000)}` }));
  assert.deepEqual(
    before.map((m) => m.event),
    ['resync'],
  );
  assert.ok(BigInt(ready.id!.split('-')[0]!) < ahead);
  const project = await alice.rpc('create_project', { project_name: 'After the move' });
  assert.equal((await stream.next())?.data.payload.id, project.id);
});

test('a client that stops reading is disconnected; it gets the rest from its last position, however long', async () => {
  const COUNT = 6000;
  const alice = await User.signup();
  const response = await new Promise<IncomingMessage>((resolve, reject) =>
    get(
      `http://localhost:${server.port}/api/realtime/events`,
      { headers: { Authorization: `Bearer ${alice.token}` } },
      resolve,
    ).on('error', reject),
  );
  // Reads up to `ready`, then nothing, as a page that is suspended.
  let text = '';
  response.on('data', (chunk: Buffer) => (text += chunk.toString()));
  while (!text.includes('event: ready')) await new Promise((r) => setTimeout(r, 20));
  response.pause();
  text = '';

  // 24 MB: more than the connection holds on the way.
  await database.owner`
    SELECT ub.notify_user(${alice.id}, 'big', jsonb_build_object('n', n, 'text', repeat('x', 4000)))
    FROM generate_series(1, ${COUNT}::int) AS n`;
  await new Promise((r) => setTimeout(r, 1500)); // the backend has read them all

  const ended = new Promise((resolve) => response.once('close', () => resolve('ended')).on('error', () => {}));
  response.resume();
  const outcome = await Promise.race([ended, new Promise((resolve) => setTimeout(() => resolve('still open'), 3000).unref())]);
  assert.equal(outcome, 'ended');
  // The last event may be cut: only whole ones count, as for a client.
  const numbers = (blocks: string[]) => blocks.map((block) => Number(/"n":\s*(\d+)/.exec(block)![1]));
  const blocks = text.split('\n\n').slice(0, -1).filter((block) => block.startsWith('event: event'));
  assert.ok(blocks.length > 0 && blocks.length < COUNT - 1000, `${blocks.length} events before the end`);

  const rest = track(await alice.ready({ lastEventId: /^id: (.+)$/m.exec(blocks.at(-1)!)![1]! }));
  assert.deepEqual(
    [...numbers(blocks), ...rest.before.map((m) => m.data.payload.n)],
    Array.from({ length: COUNT }, (_, i) => i + 1),
  );
});

test('events keep their order when their number gains a digit, live and resumed', async () => {
  const alice = await User.signup();
  const { stream, ready } = track(await alice.ready());
  await database.owner`SELECT setval(pg_get_serial_sequence('ub.events', 'id'), 99998)`;
  await database.owner`SELECT ub.notify_user(${alice.id}, 'step', to_jsonb(n)) FROM generate_series(1, 4) AS n`;
  const live = [];
  for (let i = 0; i < 4; i++) live.push((await stream.next())!);
  assert.deepEqual(live.map((m) => m.data.payload), [1, 2, 3, 4]);
  assert.match(live[1]!.id!, /-100000-/);

  const all = track(await alice.ready({ lastEventId: ready.id! }));
  assert.deepEqual(all.before.map((m) => m.data.payload), [1, 2, 3, 4]);
  const rest = track(await alice.ready({ lastEventId: live[0]!.id! }));
  assert.deepEqual(rest.before.map((m) => m.data.payload), [2, 3, 4]);
});

test('a slow transaction holds later events back, then both arrive in transaction order', async () => {
  const alice = await User.signup();
  const { stream } = track(await alice.ready());

  // A publishes first (so it has the older transaction id), then waits; B publishes and commits meanwhile.
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let published!: () => void;
  const aPublished = new Promise<void>((resolve) => (published = resolve));
  const a = database.owner.begin(async (sql) => {
    await sql`SELECT ub.notify_user(${alice.id}, 'first')`;
    published();
    await released;
  });
  await aPublished;
  await database.owner`SELECT ub.notify_user(${alice.id}, 'second')`;

  await stream.quiet(1500); // B is committed, but A (older) is still running: nothing may pass it
  release();
  await a;
  assert.equal((await stream.next())?.data.event, 'first');
  assert.equal((await stream.next())?.data.event, 'second');
});

test('a rolled-back transaction delivers nothing', async () => {
  const alice = await User.signup();
  const { stream } = track(await alice.ready());
  await assert.rejects(
    database.owner.begin(async (sql) => {
      await sql`SELECT ub.notify_user(${alice.id}, 'never')`;
      throw new Error('rollback');
    }),
  );
  await stream.quiet();
});

test('an event committed through one instance is delivered by the other', async () => {
  const alice = await User.signup();
  const { stream } = track(await alice.ready({ on: other }));
  const project = await alice.rpc('create_project', { project_name: 'Across' }, server);
  assert.equal((await stream.next())?.data.payload.id, project.id);
});

test('logout closes the streams of that session', async () => {
  const alice = await User.signup();
  const { stream } = await alice.ready();
  const response = await fetch(`http://localhost:${server.port}/api/auth/sign-out`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.token}` },
  });
  assert.equal(response.status, 200);
  assert.equal(await stream.next(), null, 'the stream ends');
  const reconnect = (await alice.stream()) as Response;
  assert.equal(reconnect.status, 401);
});

test('retention: events older than the retention (plus one hour) are deleted', async () => {
  await database.owner`
    INSERT INTO ub.events (channel, event, created_at)
    VALUES ('room:old', 'old', now() - interval '26 hours'), ('room:old', 'recent', now() - interval '24 hours')`;
  assert.ok((await server.realtime.cleanup()) >= 1);
  const left = await database.owner<
    { event: string }[]
  >`SELECT event FROM ub.events WHERE channel = 'room:old'`;
  assert.deepEqual(
    left.map((r) => r.event),
    ['recent'],
  );

  // Also when a backend starts: one that is often restarted never gets to the hour.
  await database.owner`
    INSERT INTO ub.events (channel, event, created_at) VALUES ('room:old', 'old', now() - interval '26 hours')`;
  const restarted = await start({ env: database.env() });
  try {
    for (let i = 0; ; i++) {
      const [row] = await database.owner`SELECT count(*)::int AS n FROM ub.events WHERE channel = 'room:old'`;
      if (row!.n === 1) break;
      assert.ok(i < 40, 'the old event is still there');
      await new Promise((r) => setTimeout(r, 50));
    }
  } finally {
    await restarted.close();
  }
});
