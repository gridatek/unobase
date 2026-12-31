/**
 * Saved messages (docs/features/realtime.md, "Saved, or not") on real servers, PostgreSQL migrated by Flyway with the
 * demo's db/ folder: a channel gets what `ub.publish` sent to it, resumes from its last position after a disconnect, on any
 * instance, or is told to reload; order with a slow transaction, a client that stops reading, retention. Needs Docker.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { type AddressInfo, connect as connectTcp, createServer, type Socket } from 'node:net';
import { after, before, test } from 'node:test';
import { setImmediate, setTimeout as sleep } from 'node:timers/promises';

import { allFeatures, type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { Presence } from '../src/presence.ts';
import { CHANNELS, closeSockets, connect, type Joined, quiet, rpc, signup, type User } from './users.ts';

let database: Database;
let server: RunningServer;
let other: RunningServer;

before(async () => {
  database = await startDatabase();
  server = await start({ env: database.env(), features: allFeatures(CHANNELS) });
  // A second instance on the same database: any instance delivers any message.
  other = await start({ env: database.env(), features: allFeatures(CHANNELS) });
});

after(async () => {
  closeSockets();
  await server?.close();
  await other?.close();
  await database?.stop();
});

const createProject = (user: User, name: string, on = server) => rpc(user, 'create_project', { project_name: name }, on);

/** A new connection of the user, back in a channel from a position: what it had missed, and the answer. */
async function back(user: User, position: string, { channel = 'user', on = server } = {}) {
  for (let tries = 1; ; tries++) {
    const socket = await connect(user, [], on);
    const joined = await Promise.race([socket.join(channel, position), socket.closed]);
    if ('answer' in joined) return { socket, answer: joined.answer, missed: joined.before };
    // Closed while it was joining, as the backend found its database again: it comes back, as an app does.
    assert.equal(joined.reason, 'Come back from the last position');
    assert.ok(tries < 5, 'closed 5 times');
  }
}

/** The next message's event. Not the members, which the backend sends again when its connection that listens is back. */
async function nextEvent(socket: Joined): Promise<string> {
  for (;;) {
    const message = await socket.next();
    if (message.type !== 'joined') return message.event;
  }
}

/** In the user's own channel, from now. */
async function joined(user: User, on = server): Promise<{ socket: Joined; position: string }> {
  const socket = await connect(user, [], on);
  const { answer } = await socket.join('user');
  return { socket, position: answer.position };
}

test('one connection: a channel gets what is saved and what is not, and the position to come back to', async () => {
  const alice = await signup(server);
  const { socket, position } = await joined(alice);
  assert.match(position, /^\d+-0-\d+$/, 'from now');

  const project = await createProject(alice, 'Live');
  const { position: after, ...message } = await socket.next();
  assert.deepEqual(message, { type: 'message', channel: 'user', event: 'project_created', payload: { id: project.id }, from: null });
  assert.match(after, /^\d+-[1-9]\d*-\d+$/);

  await server.broadcast(`user:${alice.id}`, 'hello');
  assert.deepEqual(await socket.next(), { type: 'message', channel: 'user', event: 'hello', payload: {}, from: null });
});

test("other users' messages never arrive", async () => {
  const [alice, bob] = [await signup(server), await signup(server)];
  const { socket } = await joined(bob);
  await createProject(alice, 'Not for Bob');
  await quiet(socket);
});

test('several channels: each its messages, in order, by the name the app used; none once left', async () => {
  const alice = await signup(server);
  const project = await createProject(alice, 'Shared');
  const channel = `project:${project.id}`;
  const socket = await connect(alice, ['user', channel], server);

  await database.owner`SELECT ub.publish(${channel}, 'renamed')`;
  await rpc(alice, 'delete_project', { project_id: project.id }, server);
  const received = [await socket.next(), await socket.next(), await socket.next()];
  assert.deepEqual(
    received.map((m) => [m.channel, m.event]),
    [[channel, 'renamed'], ['user', 'project_deleted'], [channel, 'project_deleted']],
  );

  socket.send({ type: 'leave', channel: 'user' });
  assert.equal((await socket.next()).type, 'left');
  await createProject(alice, 'After');
  await quiet(socket);
});

test('channel names: the same rule as ub.publish, at most 20 for a connection', async () => {
  const alice = await signup(server);
  const socket = await connect(alice, [], server);
  const answer = async (channel: string) => {
    socket.ws.send(JSON.stringify({ type: 'join', channel })); // wrong ones too
    const { type, code } = await socket.next();
    return code ?? type;
  };
  // Refused: a valid name, not hers to enter.
  const valid = ['general:chat.v2', 'a_b-C:1:2', 'x'.repeat(200)];
  const invalid = ['bad channel', 'a:', ':a', 'a::b', 'a.b', 'é', '', 'x'.repeat(201)];
  for (const name of [...valid, ...invalid]) {
    const ok = valid.includes(name);
    const where = name.slice(0, 40);
    assert.equal(await answer(name), ok ? 'channel_forbidden' : 'invalid_channel', where);
    const published = database.owner`SELECT ub.publish(${name}, 'e')`.then(
      () => true,
      (e: { code?: string }) => {
        assert.equal(e.code, '22023', where);
        return false;
      },
    );
    assert.equal(await published, ok, `${where}, in SQL`);
  }

  const mine = await connect(alice, [], server);
  await database.owner`
    INSERT INTO public.projects (name, owner_id) SELECT 'p' || n, ${alice.id} FROM generate_series(1, 21) AS n`;
  const projects = await database.owner<{ id: string }[]>`SELECT id FROM public.projects WHERE owner_id = ${alice.id}`;
  const answers = [];
  for (const { id } of projects) answers.push((await mine.join(`project:${id}`)).answer);
  assert.deepEqual(answers.map((a) => a.code ?? a.type), [...Array(20).fill('joined'), 'too_many_channels']);
});

test('back after a disconnect: what was missed, then joined, then live; nothing twice, on any instance', async () => {
  const alice = await signup(server);
  const { socket, position } = await joined(alice);
  socket.close();

  const missed = [];
  for (const name of ['One', 'Two', 'Three']) missed.push((await createProject(alice, name)).id);
  // On the other instance: positions are the database's, not an instance's.
  const again = await back(alice, position, { on: other });
  assert.deepEqual(again.missed.map((m) => m.payload.id), missed);
  assert.equal(again.answer.resync, undefined);
  const place = (value: string) => value.split('-').slice(0, 2).join('-');
  assert.equal(place(again.answer.position), place(again.missed[2].position));

  const live = await createProject(alice, 'Four');
  const last = await again.socket.next();
  assert.equal(last.payload.id, live.id);
  // From the last message received: nothing is sent twice.
  assert.deepEqual((await back(alice, last.position)).missed, []);
});

test('each channel comes back from its own position', async () => {
  const alice = await signup(server);
  const project = await createProject(alice, 'Shared');
  const channel = `project:${project.id}`;
  const first = await connect(alice, [], server);
  const start = (await first.join(channel)).answer.position;
  await database.owner`SELECT ub.publish(${channel}, 'one')`;
  await first.next();
  const { answer } = await first.join('user');
  first.close();
  await database.owner`SELECT ub.publish(${channel}, 'two')`;
  await database.owner`SELECT ub.notify_user(${alice.id}, 'three')`;

  const socket = await connect(alice, [], other);
  assert.deepEqual((await socket.join(channel, start)).before.map((m) => m.event), ['one', 'two']);
  assert.deepEqual((await socket.join('user', answer.position)).before.map((m) => m.event), ['three']);
});

test('a position that is invalid, or too old: resync, then live from now', async () => {
  const alice = await signup(server);
  await createProject(alice, 'Before');
  for (const position of ['garbage', `1-1-${Math.floor(Date.now() / 1000) - 25 * 3600}`]) {
    const { answer, missed } = await back(alice, position);
    assert.deepEqual([answer.type, answer.resync, missed], ['joined', true, []], position);
    assert.match(answer.position, /^\d+-0-\d+$/);
  }
});

test('a position ahead of the database (moved to another server, or restored): resync, then live from now', async () => {
  const alice = await signup(server);
  const [row] = await database.owner`SELECT (CAST(CAST(pg_snapshot_xmin(pg_current_snapshot()) AS text) AS bigint) + 1000000)::text AS tx`;
  const { socket, answer, missed } = await back(alice, `${row!.tx}-5-${Math.floor(Date.now() / 1000)}`);
  assert.deepEqual([answer.resync, missed], [true, []]);
  assert.ok(BigInt(answer.position.split('-')[0]) < BigInt(row!.tx as string));
  const project = await createProject(alice, 'After the move');
  assert.equal((await socket.next()).payload.id, project.id);
});

test("the backend's LISTEN connection lost, on the same database: apps stay connected, and get what was saved meanwhile", async () => {
  const alice = await signup(server);
  const { socket } = await joined(alice);
  const publish = (event: string) => database.owner`SELECT ub.publish(${`user:${alice.id}`}, ${event})`;
  await publish('before');
  assert.equal(await nextEvent(socket), 'before');
  const lost = await database.owner`
    SELECT pg_terminate_backend(pid) FROM pg_stat_activity
    WHERE datname = current_database() AND query ILIKE 'listen %'`;
  assert.ok(lost.length > 0);
  await publish('meanwhile');
  // And the members again, once it listens: before or after.
  const received = [await socket.next(), await socket.next()];
  assert.deepEqual(received.map(({ type, event }) => event ?? type).sort(), ['joined', 'meanwhile']);
  await publish('after');
  assert.equal(await nextEvent(socket), 'after');
});

for (const { what, catchesUp, quietJoin, pollBeforeRestore } of [
  { what: 'still behind' },
  { what: 'ahead again while the listener is away', catchesUp: true },
  { what: 'behind a recent join but ahead of the last message read', quietJoin: true },
  { what: 'after a successful poll and before LISTEN returns', pollBeforeRestore: true },
]) {
  test(`the database restored to an earlier moment while the backend runs, ${what}: apps come back, and none misses what is new`, { timeout: 60_000 }, async (t) => {
    const restored = await startDatabase();
    // What the backend is connected to: this database, then the restored one, in its place.
    const open = new Map<Socket, Socket>();
    /** Those PostgreSQL has let in. */
    const ready = new WeakSet<Socket>();
    let port = Number(database.env()['db.port']);
    /** Whether the connection that listens to the database is still to come back: it tries again, at most every 20 seconds. */
    let listenerAway = false;
    let listener: Socket | undefined;
    const retry = Promise.withResolvers<void>();
    const place = createServer((socket) => {
      socket.on('data', (sent) => {
        if (!sent.includes('listen "unobase_realtime')) return;
        if (!listenerAway) listener = socket;
        else {
          retry.resolve();
          socket.destroy();
        }
      });
      const other = connectTcp(port, database.env()['db.host']!);
      open.set(socket, other);
      socket.pipe(other).pipe(socket);
      socket.on('error', () => {}).on('close', () => (open.delete(socket), other.destroy()));
      other.on('error', () => {}).on('close', () => socket.end().resume());
      other.on('data', (said) => void (said.includes('Z\0\0\0\x05') && ready.add(socket))); // ReadyForQuery
    });
    /**
     * The restored database takes the place: every connection ends, and the backend has closed them too, so what it asks next goes
     * on new ones. None is cut while it opens: after failed attempts, postgres.js refuses every call for a moment, and a login or a
     * join would fail.
     */
    const restore = async () => {
      while ([...open.keys()].some((socket) => !ready.has(socket))) await sleep(5);
      port = Number(restored.env()['db.port']);
      const closed = [...open.keys()].map((socket) => new Promise((resolve) => socket.once('close', resolve)));
      for (const other of open.values()) other.destroy();
      await Promise.all(closed);
      await setImmediate();
    };
    const errors = t.mock.method(console, 'error');
    await once(place.listen(0), 'listening');
    let on: RunningServer | undefined;
    try {
      if (pollBeforeRestore) t.mock.timers.enable({ apis: ['setInterval'] });
      on = await start({
        env: { ...database.env(), 'db.host': 'localhost', 'db.port': String((place.address() as AddressInfo).port) },
        features: allFeatures(CHANNELS),
      });
      const alice = await signup(on);
      for (const table of ['users', 'sessions']) {
        const [row] = await database.owner`SELECT * FROM ${database.owner(`ub.${table}`)} WHERE ${alice.id} IN (id::text, to_jsonb(${database.owner(table)}) ->> 'user_id')`;
        await restored.owner`INSERT INTO ${restored.owner(`ub.${table}`)} ${restored.owner(row!)}`;
      }
      const publish = (event: string, { to = restored, channel = `user:${alice.id}` } = {}) => to.owner`SELECT ub.publish(${channel}, ${event})`;
      /** Its number of transactions, once it has had as many as `least`, and 1000 more. */
      const transactions = async (on: Database, least = 0): Promise<number> => {
        const [row] = await on.owner`SELECT CAST(pg_current_xact_id() AS text) AS tx`;
        const count = Math.max(least - Number(row!.tx), 0) + 1000;
        await on.owner.unsafe(`DO $$ BEGIN FOR i IN 1..${count} LOOP PERFORM pg_current_xact_id(); COMMIT; END LOOP; END $$`);
        return Number(row!.tx) + count;
      };
      // Joined before the moment the database is restored to: it has nothing to come back for.
      const quietRoom = await connect(alice, ['room:quiet'], on);
      // The first database goes on after that moment.
      const ahead = await transactions(database, await transactions(restored, await transactions(database)));
      const { socket, position: startPosition } = await joined(alice, on);
      let position = startPosition;
      if (!quietJoin) {
        await publish('old', { to: database });
        const old = await socket.next();
        assert.equal(old.event, 'old');
        position = old.position;
      }

      listenerAway = true;
      if (pollBeforeRestore) {
        // Lose only LISTEN. Let one poll succeed on the original database, then keep the next poll back.
        assert.ok(listener);
        listener.destroy();
        await retry.promise;
        await publish('polled', { to: database });
        t.mock.timers.tick(1000);
        const polled = await socket.next();
        assert.equal(polled.event, 'polled');
        position = polled.position;
      }
      await restore();
      const early = await back(alice, position, { on });
      assert.equal(early.answer.resync, true, JSON.stringify(early.answer));
      await publish('early');
      await publish('early', { channel: 'room:quiet' });
      if (catchesUp) {
        await transactions(restored, ahead);
        await publish('later');
        await publish('later', { channel: 'room:quiet' });
        // Keep LISTEN away until polling has delivered both sides of the old position, in order.
        assert.deepEqual([await nextEvent(early.socket), await nextEvent(quietRoom)], ['early', 'early']);
        assert.deepEqual([await nextEvent(early.socket), await nextEvent(quietRoom)], ['later', 'later']);
      }
      listenerAway = false;
      await socket.closed;
      if (!catchesUp) assert.deepEqual([await nextEvent(early.socket), await nextEvent(quietRoom)], ['early', 'early']);

      const again = await back(alice, position, { on });
      assert.equal(again.answer.resync, true);
      await publish('new');
      assert.deepEqual([await nextEvent(early.socket), await nextEvent(again.socket)], ['new', 'new']);
      assert.deepEqual(errors.mock.calls.map(({ arguments: [line] }) => line), [], 'a lost connection is only a warning');
    } finally {
      await on?.close();
      place.close();
      await restored.stop();
    }
  });
}

test('an app that stops reading is disconnected; it gets the rest from its last position, however long', async () => {
  const COUNT = 6000;
  const alice = await signup(server);
  const { socket } = await joined(alice);
  // Reads nothing anymore, as an app that is suspended.
  socket.ws.pause();
  // 24 MB: more than the connection holds on the way.
  await database.owner`
    SELECT ub.notify_user(${alice.id}, 'big', jsonb_build_object('n', n, 'text', repeat('x', 4000)))
    FROM generate_series(1, ${COUNT}::int) AS n`;
  await new Promise((r) => setTimeout(r, 1500)); // the backend has read them all

  socket.ws.resume();
  const outcome = await Promise.race([socket.closed.then(() => 'closed'), new Promise((r) => setTimeout(() => r('still open'), 3000).unref())]);
  assert.equal(outcome, 'closed');
  const received = socket.messages;
  assert.ok(received.length > 0 && received.length < COUNT - 1000, `${received.length} messages before the end`);

  const rest = await back(alice, received.at(-1).position);
  assert.deepEqual(
    [...received, ...rest.missed].map((m) => m.payload.n),
    Array.from({ length: COUNT }, (_, i) => i + 1),
  );
  assert.equal(rest.answer.resync, undefined);
});

test('messages keep their order when their number gains a digit, live and after', async () => {
  const alice = await signup(server);
  const { socket, position } = await joined(alice);
  await database.owner`SELECT setval(pg_get_serial_sequence('ub.events', 'id'), 99998)`;
  await database.owner`SELECT ub.notify_user(${alice.id}, 'step', to_jsonb(n)) FROM generate_series(1, 4) AS n`;
  const live = [];
  for (let i = 0; i < 4; i++) live.push(await socket.next());
  assert.deepEqual(live.map((m) => m.payload), [1, 2, 3, 4]);
  assert.match(live[1].position, /-100000-/);

  assert.deepEqual((await back(alice, position)).missed.map((m) => m.payload), [1, 2, 3, 4]);
  assert.deepEqual((await back(alice, live[0].position)).missed.map((m) => m.payload), [2, 3, 4]);
});

test('a slow transaction holds later messages back, then both arrive in transaction order', async () => {
  const alice = await signup(server);
  const { socket } = await joined(alice);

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

  await quiet(socket, 1500); // B is committed, but A (older) is still running: nothing may pass it
  release();
  await a;
  assert.deepEqual([(await socket.next()).event, (await socket.next()).event], ['first', 'second']);
});

test('a rolled-back transaction delivers nothing', async () => {
  const alice = await signup(server);
  const { socket } = await joined(alice);
  await assert.rejects(
    database.owner.begin(async (sql) => {
      await sql`SELECT ub.notify_user(${alice.id}, 'never')`;
      throw new Error('rollback');
    }),
  );
  await quiet(socket);
});

test('a message committed through one instance is delivered by the other', async () => {
  const alice = await signup(server);
  const { socket } = await joined(alice, other);
  const project = await createProject(alice, 'Across', server);
  assert.equal((await socket.next()).payload.id, project.id);
});

test('retention: when a backend starts, messages older than the retention (plus one hour) are deleted', async () => {
  await database.owner`
    INSERT INTO ub.events (channel, event, created_at)
    VALUES ('room:old', 'old', now() - interval '26 hours'), ('room:old', 'recent', now() - interval '24 hours')`;
  const restarted = await start({ env: database.env() });
  try {
    for (let i = 0; ; i++) {
      const left = await database.owner<{ event: string }[]>`SELECT event FROM ub.events WHERE channel = 'room:old'`;
      if (left.length === 1) {
        assert.equal(left[0]!.event, 'recent');
        break;
      }
      assert.ok(i < 40, 'the old message is still there');
      await new Promise((r) => setTimeout(r, 50));
    }
  } finally {
    await restarted.close();
  }
});

test('a saved message during the presence read is included in the join position', { timeout: 15_000 }, async (t) => {
  const user = await signup(server);
  const socket = await connect(user, [], server);
  const reading = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const members = Presence.prototype.members;
  t.mock.method(Presence.prototype, 'members', async function (this: Presence, channels: string[]) {
    reading.resolve();
    await resume.promise;
    return members.call(this, channels);
  }, { times: 1 });
  socket.send({ type: 'join', channel: 'user', ref: 'a' });
  try {
    await reading.promise;
    await createProject(user, 'During join');
    assert.equal((await socket.next()).event, 'project_created');
  } finally {
    resume.resolve();
  }
  const answer = await socket.next();
  assert.equal(answer.type, 'joined');
  socket.close();
  assert.deepEqual((await back(user, answer.position)).missed, []);
});

test('retrying a join after a failed presence read still gives a resume position', async (t) => {
  const user = await signup(server);
  const socket = await connect(user, [], server);
  t.mock.method(Presence.prototype, 'members', async () => { throw new Error('presence unavailable'); }, { times: 1 });
  assert.equal((await socket.join('user')).answer.code, 'internal_error');
  const { answer } = await socket.join('user');
  assert.match(answer.position, /^\d+-\d+-\d+$/);
  socket.close();
  await createProject(user, 'While away');
  assert.deepEqual((await back(user, answer.position)).missed.map((m) => m.event), ['project_created']);
});

test('a failed join cannot lose a resync when a saved message arrives during the presence read', { timeout: 15_000 }, async (t) => {
  const user = await signup(server);
  const witness = await connect(user, ['user'], server);
  const socket = await connect(user, [], server);
  const expired = `1-1-${Math.floor(Date.now() / 1000) - 25 * 3600}`;
  const members = Presence.prototype.members;
  const published: string[] = [];
  t.mock.method(Presence.prototype, 'members', async function (this: Presence, channels: string[]) {
    const project = await createProject(user, `During join ${published.length + 1}`);
    // Both subscriptions use the same reader. Make sure it has seen the publish before answering.
    const message = await witness.next();
    if (message.payload.id === project.id) published.push(project.id);
    if (published.length === 1) throw new Error('presence unavailable');
    return members.call(this, channels);
  }, { times: 2 });
  const first = await socket.join('user', expired);
  assert.equal(first.answer.code, 'internal_error');
  // Like the SDK, retry from the latest position received, even if the join failed.
  const retry = await socket.join('user', first.before.at(-1)?.position ?? expired);
  assert.equal(retry.answer.resync, true);
  assert.deepEqual(first.before, []);
  assert.deepEqual(retry.before, []);
  assert.equal(published.length, 2);
  // A publish during the successful retry follows its resync. Later messages arrive normally.
  assert.equal((await socket.next()).payload.id, published[1]);
  const after = await createProject(user, 'After retry');
  assert.equal((await socket.next()).payload.id, after.id);
});
