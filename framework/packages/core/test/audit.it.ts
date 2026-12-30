/**
 * The audit log (docs/database/audit-log.md), on PostgreSQL migrated by Flyway: who changed which row of a table, when and
 * how (ub.audit_changes), read with ub.row_history. That an admin acting as a user is in it: admin.it.ts. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';

import { type Database, startDatabase } from '@unobase/testing';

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
const history = (table: string, key: object) => db.asUser(bob, () => sqlFunctions(db as never).rowHistory(table, key));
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
  await assert.rejects(database.owner`UPDATE public.notes SET body = 'b'`, /public\.notes has no column "secret" anymore: call ub\.audit_changes again/);
  await audit("'public.notes', ARRAY['password']");
  await database.owner`UPDATE public.notes SET body = 'b'`;
  await database.owner`DROP TRIGGER audit_changes ON public.notes`;
  await database.owner`UPDATE public.notes SET body = 'c'`;
  assert.equal((await history('public.notes', { id: 1 })).length, 2);
});

test('a mistake is said when it is declared', async () => {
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
    return sql`EXPLAIN SELECT * FROM ub.audit_log WHERE table_name = 'public.orders' AND row_key @> '{"id": 1}'`;
  });
  assert.match(JSON.stringify(plan), /audit_log_row_key_idx/);
});
