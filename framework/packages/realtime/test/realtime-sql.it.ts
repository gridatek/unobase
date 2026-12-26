/**
 * The realtime SQL foundation (docs/features/realtime.md, step 1), on PostgreSQL migrated by Flyway with the demo's db/ folder:
 * events published from SQL with the change, the user and project channels, rollback, NOTIFY, permissions, and
 * ub.realtime_authorize. The backends' delivery (SSE, WebSocket) comes in the next steps. Needs Docker.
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

test('ub.realtime_authorize decides who may subscribe, as the user (RLS)', async () => {
  const alice = await newUser();
  const bob = await newUser();
  const project = await createProject(alice, 'Private');
  const may = (user: string | null, channel: string) =>
    db.asUser(
      user,
      async (sql) => (await sql<{ ok: boolean }[]>`SELECT ub.realtime_authorize(${channel}) AS ok`)[0]!.ok,
    );

  assert.equal(await may(alice, `project:${project.id}`), true);
  assert.equal(await may(bob, `project:${project.id}`), false, "another user's project");
  assert.equal(await may(null, `project:${project.id}`), false, 'anonymous');
  assert.equal(await may(alice, `user:${bob}`), false, "someone else's user channel");
  assert.equal(await may(alice, 'project:not-a-uuid'), false);
  assert.equal(await may(alice, 'anything'), false);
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
