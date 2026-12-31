/**
 * The audit log (docs/database/audit-log.md), on PostgreSQL migrated by Flyway: who changed which row of a table, when and
 * how (ub.audit_changes), read with ub.row_history. That an admin acting as a user is in it: admin.it.ts. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';

import { type Database, startDatabase } from '@unobase/testing';
import { TEST_SETTINGS } from '@unobase/testing/settings';
import { loadConfig } from '../src/config.ts';

import { type Db, dbFor } from '../src/db.ts';
import { type RowChange, sqlFunctions } from '../src/sql-functions.ts';

let database: Database;
let db: Db;
const [ada, bob, staff] = [randomUUID(), randomUUID(), randomUUID()];

before(async () => {
  database = await startDatabase();
  db = dbFor(database.app);
  await database.owner.unsafe(`
    CREATE TABLE public.orders (id bigint PRIMARY KEY, status text NOT NULL, total numeric, note text, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.members (project_id integer, user_id uuid, role text NOT NULL, PRIMARY KEY (project_id, user_id));
    CREATE TABLE public.loose (word text);
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.orders, public.members TO ub_caller`);
  await audit("'public.orders', ignored_columns => ARRAY['updated_at']");
  await audit("'public.members'");
});

after(async () => {
  await database?.stop();
});

beforeEach(async () => {
  await database.owner`TRUNCATE public.orders, public.members, ub.audit_log`;
});

const audit = (args: string) => database.owner.unsafe(`SELECT ub.audit_changes(${args})`);
/** As a function of the project reads it: in a request, whoever is calling. */
const history = (table: string, key: object) => db.asUser(bob, () => sqlFunctions(db as never, loadConfig(TEST_SETTINGS)).rowHistory(table, key));
const told = (changes: RowChange[]) =>
  changes.map(({ change, userId, oldValues, newValues }) => ({ change, userId, oldValues, newValues }));

test('each change of a row: who, when, and only what changed; the newest first', async () => {
  await db.asUser(ada, (sql) => sql`INSERT INTO public.orders (id, status, total) VALUES (1, 'new', 12.50), (2, 'new', 1)`);
  await db.asUser(bob, (sql) => sql`UPDATE public.orders SET status = 'paid', note = 'by card', updated_at = now() + interval '1 h' WHERE id = 1`);
  // Nothing that is followed changes: nothing to say.
  await db.asUser(bob, (sql) => sql`UPDATE public.orders SET status = 'paid', updated_at = now() + interval '2 h' WHERE id = 1`);
  await db.asSystem((sql) => sql`DELETE FROM public.orders WHERE id = 1`);

  const changes = await history('public.orders', { id: 1 });
  assert.deepEqual(told(changes), [
    { change: 'delete', userId: null, oldValues: { id: 1, status: 'paid', total: 12.5, note: 'by card' }, newValues: null },
    { change: 'update', userId: bob, oldValues: { status: 'new', note: null }, newValues: { status: 'paid', note: 'by card' } },
    { change: 'insert', userId: ada, oldValues: null, newValues: { id: 1, status: 'new', total: 12.5, note: null } },
  ]);
  const [last] = changes;
  assert.deepEqual([last!.tableName, last!.rowKey, last!.impersonatedBy], ['public.orders', { id: 1 }, null]);
  assert.ok(Math.abs(Date.parse(last!.createdAt) - Date.now()) < 60_000, last!.createdAt);
  assert.equal((await history('public.orders', {})).length, 4, 'every row of the table');
});

test('a key of several columns: one row, or all those of one column', async () => {
  await db.asUser(ada, (sql) => sql`INSERT INTO public.members VALUES (1, ${ada}, 'owner'), (1, ${bob}, 'guest'), (2, ${bob}, 'guest')`);
  await db.asUser(ada, (sql) => sql`UPDATE public.members SET role = 'editor' WHERE project_id = 1 AND user_id = ${bob}`);
  assert.deepEqual(told(await history('public.members', { project_id: 1, user_id: bob })).map(({ change }) => change), ['update', 'insert']);
  assert.equal((await history('public.members', { project_id: 1 })).length, 3);
  assert.deepEqual(await history('public.members', { project_id: 9 }), []);
});

test('a row whose key changed keeps its history, and no other row that had the key', async () => {
  const run = (query: string) => db.asUser(ada, (sql) => sql.unsafe(query));
  await run("INSERT INTO public.orders (id, status) VALUES (11, 'another row')");
  await run('DELETE FROM public.orders WHERE id = 11');
  await run("INSERT INTO public.orders (id, status) VALUES (11, 'new')");
  await run("UPDATE public.orders SET status = 'paid' WHERE id = 11");
  await run('UPDATE public.orders SET id = 22 WHERE id = 11');
  await run("INSERT INTO public.orders (id, status) VALUES (11, 'a third row')");
  await run("UPDATE public.orders SET id = 33, status = 'sent' WHERE id = 22");
  await run('DELETE FROM public.orders WHERE id = 33');

  const changes = await history('public.orders', { id: 33 });
  assert.deepEqual(changes.map(({ change, rowKey, newRowKey, newValues }) => [change, rowKey, newRowKey, newValues && newValues['status']]), [
    ['delete', { id: 33 }, null, null],
    ['update', { id: 22 }, { id: 33 }, 'sent'],
    ['update', { id: 11 }, { id: 22 }, undefined],
    ['update', { id: 11 }, null, 'paid'],
    ['insert', { id: 11 }, null, 'new'],
  ]);
  // A key it had: until it changed. 11 was three rows'.
  assert.deepEqual((await history('public.orders', { id: 22 })).map(({ id }) => id), changes.slice(1).map(({ id }) => id));
  assert.equal((await history('public.orders', { id: 11 })).length, 6);

  // A part of a key.
  await run(`INSERT INTO public.members VALUES (1, '${ada}', 'owner'), (1, '${bob}', 'guest')`);
  await run(`UPDATE public.members SET project_id = 2 WHERE user_id = '${bob}'`);
  assert.deepEqual((await history('public.members', { project_id: 2 })).map(({ change }) => change), ['update', 'insert']);
  assert.equal((await history('public.members', { project_id: 1 })).length, 3);
});

test('a key is the same, not one that holds it: an array, a document', async () => {
  await database.owner.unsafe(`
    CREATE TABLE public.routes (stops integer[] PRIMARY KEY);
    CREATE TABLE public.pages (path jsonb PRIMARY KEY)`);
  await audit("'public.routes'");
  await audit("'public.pages'");
  await database.owner`INSERT INTO public.routes VALUES ('{1,2}'), ('{2,1}'), ('{1,2,3}')`;
  await database.owner`INSERT INTO public.pages VALUES ('{"a":1}'), ('{"a":1,"b":2}')`;
  assert.deepEqual((await history('public.routes', { stops: [1, 2] })).map(({ rowKey }) => rowKey), [{ stops: [1, 2] }]);
  assert.deepEqual((await history('public.pages', { path: { a: 1 } })).map(({ rowKey }) => rowKey), [{ path: { a: 1 } }]);
});

test("a number that JavaScript can't hold is its text, never another number", async () => {
  await database.owner`INSERT INTO public.orders (id, status) VALUES (9007199254740992, 'new'), (9007199254740993, 'new'), (-42, 'new')`;
  const [change, ...others] = await history('public.orders', { id: 9007199254740993n });
  assert.deepEqual([change!.rowKey, change!.newValues!['id'], others], [{ id: '9007199254740993' }, '9007199254740993', []]);
  assert.deepEqual((await history('public.orders', { id: -42 }))[0]!.rowKey, { id: -42 });
});

test('undone with the change', async () => {
  await assert.rejects(db.asUser(ada, async (sql) => {
    await sql`INSERT INTO public.orders (id, status) VALUES (1, 'new')`;
    throw new Error('no');
  }), /no/);
  assert.deepEqual(await history('public.orders', { id: 1 }), []);
});

test('an admin acting as a user: both are said', async () => {
  await db.asUser(ada, (sql) => sql`INSERT INTO public.orders (id, status) VALUES (1, 'new')`, { impersonatedBy: staff });
  const [change] = await history('public.orders', { id: 1 });
  assert.deepEqual([change!.userId, change!.impersonatedBy], [ada, staff]);
  const who = (options = {}) => db.asUser(ada, async (sql) => (await sql`SELECT ub.impersonated_by() AS id`)[0]!.id, options);
  assert.deepEqual([await who({ impersonatedBy: staff }), await who()], [staff, null]);
});

test('nobody can write or change an entry but the trigger; the application may delete the old ones', async () => {
  await db.asUser(ada, (sql) => sql`INSERT INTO public.orders (id, status) VALUES (1, 'new')`);
  const denied = /permission denied for table audit_log/;
  const forged = (sql: any) => sql`INSERT INTO ub.audit_log (table_name, row_key, change) VALUES ('public.orders', '{}', 'update')`;
  for (const write of [forged, (sql: any) => sql`UPDATE ub.audit_log SET user_id = ${bob}`]) {
    await assert.rejects(db.asSystem(write), denied);
    await assert.rejects(db.asUser(ada, write), denied);
  }
  await assert.rejects(db.asUser(ada, (sql) => sql`SELECT * FROM ub.audit_log`), denied);
  await assert.rejects(db.asUser(ada, (sql) => sql`DELETE FROM ub.audit_log`), denied);
  assert.equal((await db.asSystem((sql) => sql`DELETE FROM ub.audit_log WHERE created_at < now() - interval '1 year'`)).count, 0);
  assert.equal((await db.asSystem((sql) => sql`DELETE FROM ub.audit_log WHERE user_id = ${ada}`)).count, 1);
});

test("nobody can say what another table's changes are, with its trigger on a table of their own", async () => {
  for (const as of [(work: any) => db.asSystem(work), (work: any) => db.asUser(ada, work)]) {
    await assert.rejects(as(async (sql: any) => {
      await sql`CREATE TEMPORARY TABLE mine (id bigint PRIMARY KEY)`;
      await sql.unsafe("CREATE TRIGGER forged AFTER INSERT ON mine FOR EACH ROW EXECUTE FUNCTION ub.audit_change('public.orders', '{id}', '{}')");
    }), /permission denied for function ub\.audit_change/);
  }
});

test('an entry has the name the table has now', async () => {
  await database.owner`CREATE TABLE public.bills (id integer PRIMARY KEY)`;
  await audit("'public.bills'");
  await database.owner`ALTER TABLE public.bills RENAME TO invoices`;
  await database.owner`INSERT INTO public.invoices VALUES (1)`;
  assert.deepEqual((await history('public.invoices', { id: 1 })).map(({ tableName }) => tableName), ['public.invoices']);
});

test("a partition's changes are its table's", async () => {
  // Attached, a partition has its columns in an order of its own.
  await database.owner.unsafe(`
    CREATE TABLE public.visits (id integer PRIMARY KEY, secret text, page text) PARTITION BY RANGE (id);
    CREATE TABLE public.visits_1 (gone text, page text, id integer NOT NULL, secret text);
    ALTER TABLE public.visits_1 DROP COLUMN gone;
    ALTER TABLE public.visits ATTACH PARTITION public.visits_1 FOR VALUES FROM (1) TO (100)`);
  await audit("'public.visits', ARRAY['secret']");
  await database.owner`INSERT INTO public.visits VALUES (1, 'hidden', '/')`;
  for (const table of ['public.visits', 'public.visits_1']) {
    const changes = await history(table, { id: 1 });
    assert.deepEqual(changes.map(({ tableName, newValues }) => [tableName, newValues]), [['public.visits', { id: 1, page: '/' }]]);
  }
  await assert.rejects(audit("'public.visits_1'"), /public\.visits_1 is a partition: follow public\.visits/);
});

test('restored from a dump, where PostgreSQL numbers the columns again, a table is followed as before', async () => {
  await database.owner`CREATE TABLE public.letters (gone text, id integer PRIMARY KEY, secret text, body text)`;
  await database.owner`ALTER TABLE public.letters DROP COLUMN gone`;
  await audit("'public.letters', ARRAY['secret']");
  const { container } = database;
  const [user, name] = [container.getUsername(), container.getDatabase()];
  const { exitCode, output } = await container.exec(['sh', '-c', `createdb -U ${user} restored && pg_dump -U ${user} ${name} | psql -U ${user} -q -v ON_ERROR_STOP=1 restored`]);
  assert.equal(exitCode, 0, output);
  const restored = database.pool(user, container.getPassword(), 1, 'restored');
  try {
    await restored`INSERT INTO public.letters VALUES (1, 'hidden', 'Hello')`;
    const [entry] = await restored`SELECT table_name, new_values FROM ub.row_history('public.letters', '{"id": 1}')`;
    assert.deepEqual({ ...entry }, { table_name: 'public.letters', new_values: { id: 1, body: 'Hello' } });
  } finally {
    await restored.end();
  }
});

test('called again: its new columns, once each; dropped, nothing more', async () => {
  await database.owner`CREATE TABLE public.notes (id integer PRIMARY KEY, body text, secret text)`;
  await audit("'public.notes'");
  await audit("'public.notes', ARRAY['secret']");
  await database.owner`INSERT INTO public.notes VALUES (1, 'a', 'hidden')`;
  await database.owner`UPDATE public.notes SET secret = 'changed'`;
  assert.deepEqual(told(await history('public.notes', { id: 1 })), [
    { change: 'insert', userId: null, oldValues: null, newValues: { id: 1, body: 'a' } },
  ]);
  // Renamed, it would no longer be left out: no write until it is said again.
  await database.owner`ALTER TABLE public.notes RENAME COLUMN secret TO password`;
  const refused = /The column "secret" of public\.notes was renamed, removed or replaced: call ub\.audit_changes again/;
  await assert.rejects(database.owner`UPDATE public.notes SET body = 'b'`, refused);
  // Another column with its name doesn't make it another one.
  await database.owner`ALTER TABLE public.notes ADD COLUMN secret text`;
  await assert.rejects(database.owner`UPDATE public.notes SET body = 'b'`, refused);
  await audit("'public.notes', ARRAY['password']");
  await database.owner`UPDATE public.notes SET body = 'b'`;
  await database.owner`DROP TRIGGER audit_changes ON public.notes`;
  await database.owner`UPDATE public.notes SET body = 'c'`;
  assert.equal((await history('public.notes', { id: 1 })).length, 2);
});

test('a primary key that includes other columns is only its own', async () => {
  await database.owner`CREATE TABLE public.codes (id integer, code text, PRIMARY KEY (id) INCLUDE (code))`;
  await audit("'public.codes', ARRAY['code']");
  await database.owner`INSERT INTO public.codes VALUES (1, 'hidden')`;
  assert.deepEqual((await history('public.codes', { id: 1 })).map(({ rowKey, newValues }) => [rowKey, newValues]), [[{ id: 1 }, { id: 1 }]]);
});

test('a mistake is said when it is declared', async () => {
  await database.owner`CREATE TABLE public.swaps (id integer PRIMARY KEY DEFERRABLE)`;
  await assert.rejects(audit("'public.swaps'"), /primary key of public\.swaps is DEFERRABLE/);
  await assert.rejects(audit("'public.loose'"), /public\.loose has no primary key/);
  await assert.rejects(audit("'public.orders', ARRAY['stauts']"), /public\.orders has no column "stauts"/);
  await assert.rejects(audit("'public.orders', ARRAY['id']"), /"id" is in the primary key of public\.orders/);
  await assert.rejects(audit("'ub.audit_log'"), /can't follow itself/);
  await assert.rejects(audit("'public.nothing'"), /relation "public.nothing" does not exist/);
  await assert.rejects(db.asUser(ada, (sql) => sql`SELECT ub.audit_changes('public.orders')`), /must be owner of|permission denied/);
});

test('the history of a row is found without reading the whole log', async () => {
  const plan = await database.owner.begin(async (sql) => {
    await sql`SET LOCAL enable_seqscan = off`;
    return sql`EXPLAIN SELECT * FROM ub.audit_log WHERE table_name = 'public.orders' AND (row_key @> '{"id": 1}' OR new_row_key @> '{"id": 1}')`;
  });
  assert.match(JSON.stringify(plan), /audit_log_row_key_idx.*audit_log_new_row_key_idx/);
});
