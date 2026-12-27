/**
 * The realtime SQL foundation (docs/features/realtime.md, step 1), on PostgreSQL migrated by Flyway with the demo's db/ folder:
 * events published from SQL with the change, the user and project channels, rollback, NOTIFY, permissions, and the
 * changes of a table (ub.publish_changes). What the backends do with it: saved.it.ts and connections.it.ts. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import { type Database, startDatabase } from '@unobase/testing';

import { type Db, dbFor } from '../../core/src/db.ts';

let database: Database;
let db: Db;

before(async () => {
  database = await startDatabase();
  db = dbFor(database.app);
});

after(async () => {
  await database?.stop();
});

interface EventRow {
  id: string;
  tx: string;
  channel: string;
  event: string;
  payload: Record<string, unknown>;
}

async function newUser(): Promise<string> {
  const id = randomUUID();
  await database.owner`INSERT INTO ub.users (id, name, email, email_verified) VALUES (${id}, '', ${`${id}@example.com`}, false)`;
  return id;
}

/** The events of some channels, as the application account reads them (delivery), as a plain array. */
async function events(...channels: string[]): Promise<EventRow[]> {
  const rows = await db.asSystem(
    (sql) =>
      sql<
        EventRow[]
      >`SELECT id, tx, channel, event, payload FROM ub.events WHERE channel IN ${sql(channels)} ORDER BY id`,
  );
  return [...rows];
}

const createProject = (user: string, name: string) =>
  db.asUser(user, async (sql) => (await sql<{ id: string }[]>`SELECT * FROM fn.create_project(${name})`)[0]!);

test('creating a project stores an event for its owner, sent once after the commit', async () => {
  const user = await newUser();
  const woken: string[] = [];
  const listener = await database.app.listen('unobase_realtime', (payload) => woken.push(payload));
  try {
    const project = await createProject(user, 'Hello');
    const stored = await events(`user:${user}`);
    assert.equal(stored.length, 1);
    assert.equal(stored[0]!.event, 'project_created');
    assert.deepEqual(stored[0]!.payload, { id: project.id });

    // NOTIFY wakes the backends after the commit; it carries no data.
    for (let i = 0; i < 50 && woken.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(woken, ['']);
  } finally {
    await listener.unlisten();
  }
});

test('a change that rolls back stores no event', async () => {
  const user = await newUser();
  await assert.rejects(
    db.asUser(user, async (sql) => {
      await sql`SELECT * FROM fn.create_project('Rolled back')`;
      throw new Error('rollback');
    }),
    /rollback/,
  );
  assert.deepEqual(await events(`user:${user}`), []);
});

test("deleting a project notifies its owner and the project's channel, in one transaction", async () => {
  const user = await newUser();
  const project = await createProject(user, 'To delete');
  await db.asUser(user, (sql) => sql`SELECT fn.delete_project(${project.id})`);

  const deleted = (await events(`user:${user}`, `project:${project.id}`)).filter((e) => e.event === 'project_deleted');
  assert.deepEqual(
    deleted.map((e) => e.channel),
    [`user:${user}`, `project:${project.id}`],
  );
  assert.equal(deleted[0]!.tx, deleted[1]!.tx, 'same transaction: delivered together');
});

test('requests publish only through the functions, and never read events', async () => {
  const user = await newUser();
  for (const statement of [
    'SELECT * FROM ub.events',
    "INSERT INTO ub.events (channel, event) VALUES ('x', 'y')",
  ]) {
    await assert.rejects(
      db.asUser(user, (sql) => sql.unsafe(statement)),
      /permission denied for table events/,
    );
  }
  await db.asUser(user, (sql) => sql`SELECT ub.publish('room:general', 'hello', '{"x": 1}')`);
  const [stored] = await events('room:general');
  assert.equal(stored?.event, 'hello');

  // The application account can delete (retention).
  const deleted = await db.asSystem((sql) => sql`DELETE FROM ub.events WHERE channel = 'room:general'`);
  assert.equal(deleted.count, 1);
});

test('channels, event names and payloads are checked (22023: invalid input)', async () => {
  const user = await newUser();
  for (const statement of [
    "SELECT ub.publish('bad channel!', 'e')",
    "SELECT ub.publish('room:a', '1bad')",
    "SELECT ub.publish('room:a', 'e', jsonb_build_object('big', repeat('x', 5000)))",
    "SELECT ub.broadcast('bad channel!', 'e')",
    "SELECT ub.broadcast('room:a', '1bad')",
    "SELECT ub.broadcast('room:a', 'e', jsonb_build_object('big', repeat('x', 5000)))",
    "SELECT ub.recheck_channel('bad channel!')",
  ]) {
    await assert.rejects(
      db.asUser(user, (sql) => sql.unsafe(statement)),
      (e: { code?: string }) => e.code === '22023',
      statement,
    );
  }
  // No user: nothing to do, and the change it belongs to is not failed.
  await db.asUser(user, (sql) => sql`SELECT ub.notify_user(NULL, 'ignored')`);
});

/** A table of the project, that everyone may write, and what its changes sent to channels: `[channel, payload]`. */
async function table(name: string, columns: string) {
  const { owner } = database;
  await owner.unsafe(`CREATE TABLE public.${name} (${columns}); GRANT SELECT, INSERT, UPDATE, DELETE ON public.${name} TO ub_caller`);
  let seen = 0;
  return {
    publish: (call: string) => owner.unsafe(`SELECT ub.publish_changes('public.${name}', ${call})`),
    sent: async () => {
      const rows = await db.asSystem((sql) => sql<EventRow[]>`SELECT id, channel, payload FROM ub.events WHERE event = ${name} AND id > ${seen} ORDER BY id`);
      seen = Number(rows.at(-1)?.id ?? seen);
      return rows.map((row) => [row.channel, row.payload]);
    },
  };
}

test('publish_changes: each change of a row goes to its channel, with the columns named', async () => {
  const moves = await table('moves', 'id int PRIMARY KEY, room_id int, x int, secret text');
  await moves.publish("'room:{room_id}', columns => ARRAY['id', 'x']");
  const user = await newUser();
  const run = (statement: string) => db.asUser(user, (sql) => sql.unsafe(statement));

  await run("INSERT INTO public.moves VALUES (1, 42, 3, 'a'), (2, 43, 5, 'b')");
  assert.deepEqual(await moves.sent(), [
    ['room:42', { change: 'insert', row: { id: 1, x: 3 } }],
    ['room:43', { change: 'insert', row: { id: 2, x: 5 } }],
  ]);
  await run('UPDATE public.moves SET x = 4 WHERE id = 1');
  assert.deepEqual(await moves.sent(), [['room:42', { change: 'update', row: { id: 1, x: 4 } }]]);
  await run('DELETE FROM public.moves WHERE id = 1');
  assert.deepEqual(await moves.sent(), [['room:42', { change: 'delete', row: { id: 1, x: 4 } }]]);

  // Nothing they may see has changed: they aren't told that something did.
  await run("UPDATE public.moves SET secret = 'c' WHERE id = 2");
  assert.deepEqual(await moves.sent(), []);
  // To another room: out of the first one.
  await run('UPDATE public.moves SET room_id = 44 WHERE id = 2');
  assert.deepEqual(await moves.sent(), [
    ['room:43', { change: 'delete', row: { id: 2, x: 5 } }],
    ['room:44', { change: 'insert', row: { id: 2, x: 5 } }],
  ]);
  // Another key is another row.
  await run('UPDATE public.moves SET id = 3 WHERE id = 2');
  assert.deepEqual((await moves.sent()).map(([, payload]) => payload), [
    { change: 'delete', row: { id: 2, x: 5 } },
    { change: 'insert', row: { id: 3, x: 5 } },
  ]);
  // In no room, then undone: nobody is told.
  await run('INSERT INTO public.moves VALUES (4, NULL, 1)');
  await assert.rejects(run('INSERT INTO public.moves VALUES (5, 42, 1); SELECT 1 / 0'), /division by zero/);
  assert.deepEqual(await moves.sent(), []);
});

test('publish_changes: without columns, the primary key, at every update', async () => {
  const seats = await table('seats', 'plane text, seat int, taken boolean, PRIMARY KEY (plane, seat)');
  await seats.publish("'seats'");
  const run = (statement: string) => database.owner.unsafe(statement);
  await run("INSERT INTO public.seats VALUES ('A320', 1, false)");
  await run('UPDATE public.seats SET taken = true');
  await run('UPDATE public.seats SET taken = true');
  const row = { plane: 'A320', seat: 1 };
  assert.deepEqual(await seats.sent(), [['seats', { change: 'insert', row }], ['seats', { change: 'update', row }]], 'not the one that changed nothing');
});

test('publish_changes: a channel for each call; again for the same one, its new columns', async () => {
  const cards = await table('cards', 'id int PRIMARY KEY, game_id int, owner_id uuid, face text');
  await cards.publish("'game:{game_id}', ARRAY['id', 'face']");
  await cards.publish("'game:{game_id}'");
  await cards.publish("'user:{owner_id}', ARRAY['face']");
  const owner = randomUUID();
  await database.owner`INSERT INTO public.cards VALUES (1, 7, ${owner}, 'queen')`;
  assert.deepEqual(new Map(await cards.sent() as [string, unknown][]), new Map<string, unknown>([
    ['game:7', { change: 'insert', row: { id: 1 } }],
    [`user:${owner}`, { change: 'insert', row: { face: 'queen' } }],
  ]));

  // Not anymore: a trigger, with the channel in its name.
  await database.owner.unsafe('DROP TRIGGER "publish_changes game:{game_id}" ON public.cards');
  await database.owner`DELETE FROM public.cards`;
  assert.deepEqual((await cards.sent()).map(([channel]) => channel), [`user:${owner}`]);
});

test('publish_changes never refuses a write: a row too big is sent as its key, and one that has no channel is not sent', async () => {
  const notes = await table('notes', 'id int PRIMARY KEY, topic text, body text');
  await notes.publish("'notes:{topic}', ARRAY['id', 'body']");
  await database.owner`INSERT INTO public.notes VALUES (1, 'tea', ${'x'.repeat(5000)}), (2, 'green tea', ''), (3, 'tea:green', ''), (4, ${'x'.repeat(200)}, '')`;
  assert.deepEqual(await notes.sent(), [['notes:tea', { change: 'insert', row: { id: 1 }, partial: true }]]);
});

test('publish_changes, a row too big: never a column that was not named, nor a write refused', async () => {
  const big = 'x'.repeat(5000);
  const partial = (row: object) => ({ change: 'insert', row, partial: true });

  const posts = await table('posts', 'id int PRIMARY KEY, title text');
  await posts.publish("'posts', ARRAY['title']");
  await database.owner`INSERT INTO public.posts VALUES (1, ${big})`;
  assert.deepEqual(await posts.sent(), [['posts', partial({})]], 'the key was not named');

  const lines = await table('lines', 'invoice int, line int, text text, PRIMARY KEY (invoice, line)');
  await lines.publish("'lines', ARRAY['line', 'text']");
  await database.owner`INSERT INTO public.lines VALUES (7, 1, ${big})`;
  assert.deepEqual(await lines.sent(), [['lines', partial({ line: 1 })]], 'only a part of the key was named');

  const pages = await table('pages', 'path text PRIMARY KEY');
  await pages.publish("'pages'");
  await database.owner`INSERT INTO public.pages VALUES (${big})`;
  assert.deepEqual(await pages.sent(), [['pages', partial({})]], 'the key itself is too big');
});

test('publish_changes: a mistake is said when it is declared, and a column that is gone at the first write', async () => {
  const { publish } = await table('scores', 'id int, room_id int, points int');
  for (const [call, error] of [
    ["'room:{room}', ARRAY['points']", /public\.scores has no column "room"/],
    ["'room:{room_id}', ARRAY['point']", /public\.scores has no column "point"/],
    ["'room:{room_id}'", /public\.scores has no primary key: name the columns to send/],
    ["'room {room_id}', ARRAY['points']", /Invalid realtime channel: room \{room_id\}/],
    ["'room:{}', ARRAY['points']", /Invalid realtime channel: room:\{\}/],
    [`'${'x'.repeat(48)}', ARRAY['points']`, /at most 47/],
  ] as const) {
    await assert.rejects(publish(call), error, call);
  }
  await assert.rejects(database.owner.unsafe("SELECT ub.publish_changes('public.nothing', 'room')"), /relation "public.nothing" does not exist/);
  await assert.rejects(db.asUser(await newUser(), (sql) => sql`SELECT ub.publish_changes('public.scores', 'scores', ARRAY['points'])`), /must be owner of|permission denied/);

  await publish("'room:{room_id}', ARRAY['points']");
  await database.owner.unsafe('ALTER TABLE public.scores RENAME points TO total');
  await assert.rejects(database.owner.unsafe('INSERT INTO public.scores VALUES (1, 1, 1)'), /public\.scores has no column "points" anymore/);
});
