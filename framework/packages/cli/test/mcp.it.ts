/**
 * `unobase mcp` (docs/get-started/cli.md, "Your AI assistant"), as an assistant uses it: started by the official client, on a
 * project's database. Needs Docker.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { APP_PASSWORD, APP_USER, type Database, startDatabase } from '@unobase/testing';

const MAIN = resolve(import.meta.dirname, '../src/main.ts');

let db: Database;
let root: string;
let client: Client;

before(async () => {
  db = await startDatabase();
  await db.owner.unsafe(`
    INSERT INTO ub.users (email, name, email_verified) VALUES ('ada@example.com', 'Ada', true), ('bob@example.com', 'Bob', true);
    CREATE TABLE public.notes (id int PRIMARY KEY, user_id uuid NOT NULL REFERENCES ub.users (id), text text NOT NULL);
    INSERT INTO public.notes SELECT 1, id, 'of Ada' FROM ub.users WHERE name = 'Ada';
    INSERT INTO public.notes SELECT 2, id, 'of Bob' FROM ub.users WHERE name = 'Bob';
    ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;
    CREATE POLICY own ON public.notes USING (user_id = ub.user_id());
    CREATE TABLE public.towns (name text, people bigint, founded timestamptz);
    INSERT INTO public.towns SELECT 'Town ' || n, n, '2026-01-02T03:04:05Z' FROM generate_series(1, 5000) n;
    CREATE FUNCTION fn.list_notes() RETURNS SETOF text LANGUAGE sql AS $$ SELECT text FROM public.notes $$;
    CREATE FUNCTION fn.add_town(name text) RETURNS void LANGUAGE sql AS $$ INSERT INTO public.towns VALUES (name) $$;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.notes, public.towns TO ub_caller, ${APP_USER}`);
  root = mkdtempSync(join(tmpdir(), 'unobase-mcp-'));
  mkdirSync(join(root, 'unobase'));
  writeFileSync(join(root, 'unobase', 'unobase.yaml'), 'project: shop\n');
  settings(db.container.getPort());
  client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [MAIN, 'mcp', 'unobase'], cwd: root }));
});

after(async () => {
  await client?.close();
  if (root) rmSync(root, { recursive: true, force: true });
  await db?.stop();
});

/** This machine's settings: the test's database. */
const settings = (port: number) =>
  writeFileSync(
    join(root, 'unobase', 'unobase-local.yaml'),
    `db:
  host: ${db.container.getHost()}
  port: ${port}
  name: ${db.container.getDatabase()}
  app-user: ${APP_USER}
  app-password: ${APP_PASSWORD}
  ssl: disable
`,
  );

async function call(name: string, args: object): Promise<{ failed: boolean; text: string }> {
  const { content, isError = false } = await client.callTool({ name, arguments: { ...args } });
  return { failed: isError, text: (content as { text: string }[]).map(({ text }) => text).join('\n') };
}
const sql = (query: string, user?: string) => call('run_sql', { query, ...(user && { user }) });
/** The rows of an answer: its last line. */
const rows = ({ failed, text }: { failed: boolean; text: string }) => {
  assert.equal(failed, false, text);
  return JSON.parse(text.split('\n').at(-1)!) as unknown[];
};

test('two tools, which only read, and what the project is', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(({ name, annotations }) => [name, annotations?.readOnlyHint]), [['read_docs', true], ['run_sql', true]]);
  assert.match(client.getInstructions()!, /shop/);
  assert.match(client.getInstructions()!, /unobase migrate/);
});

test('the docs: the list of the pages, then a page, by its path or by a link to it', async () => {
  const { text } = await call('read_docs', {});
  assert.match(text, /\(features\/storage\.md\)/);
  for (const page of ['features/storage.md', '../features/storage.md#limits', 'https://github.com/gridatek/unobase/blob/main/docs/features/storage.md']) {
    assert.match((await call('read_docs', { page })).text, /^# Storage/, page);
  }
  for (const page of ['features/nothing.md', '../package.json', 'C:/Windows/win.ini', '/etc/passwd']) {
    const { failed, text } = await call('read_docs', { page });
    assert.equal(failed, true, page);
    assert.match(text, /No such page/);
  }
});

test("a query's rows, with the API's values; many are cut, and it says so", async () => {
  assert.deepEqual(rows(await sql('SELECT * FROM public.towns WHERE people = 1')), [
    { name: 'Town 1', people: 1, founded: '2026-01-02T03:04:05+00:00' },
  ]);
  assert.deepEqual(rows(await sql('SELECT 1 AS a WHERE false')), []);
  const many = await sql('SELECT * FROM public.towns ORDER BY people');
  assert.equal(rows(many).length, 100);
  assert.match(many.text, /first 100 rows/);
  const wide = await sql("SELECT repeat('x', 19000) AS text FROM generate_series(1, 50)");
  assert.ok(wide.text.length < 50_000, String(wide.text.length));
  assert.match(wide.text, /first 2 rows/);
  assert.match((await sql("SELECT repeat('x', 200000) AS text")).text, /too long/);
});

test("as a user: their rows, by the table's policies; without one, it says that rows are hidden", async () => {
  assert.deepEqual(rows(await sql('SELECT text FROM public.notes', 'Ada@example.com')), [{ text: 'of Ada' }]);
  assert.deepEqual(rows(await sql('SELECT * FROM fn.list_notes()', 'bob@example.com')), [{ list_notes: 'of Bob' }]);
  assert.deepEqual(rows(await sql('SELECT text FROM public.notes', 'visitor')), []);
  const hidden = await sql('SELECT * FROM public.notes');
  assert.equal(hidden.failed, true);
  assert.match(hidden.text, /row-level security.*\n?.*`user`/);
  const unknown = await sql('SELECT 1', 'eve@example.com');
  assert.deepEqual([unknown.failed, unknown.text], [true, 'No user has the address eve@example.com']);
});

test("it can't write, whatever the query", async () => {
  const count = async () => (await db.owner`SELECT count(*) AS n FROM public.towns`)[0]!.n;
  const before = await count();
  for (const query of [
    'DELETE FROM public.towns',
    "SELECT fn.add_town('New')",
    'COMMIT; DELETE FROM public.towns',
    'SELECT 1; DELETE FROM public.towns',
    'DO $$ BEGIN SET TRANSACTION READ WRITE; DELETE FROM public.towns; END $$',
    'DO $$ BEGIN COMMIT; DELETE FROM public.towns; END $$',
    "DO $$ BEGIN PERFORM set_config('transaction_read_only', 'off', true); DELETE FROM public.towns; END $$",
    'DROP TABLE public.towns',
    "COPY (SELECT 1) TO PROGRAM 'touch /tmp/written'",
    "SELECT pg_read_file('/etc/passwd')",
    "SELECT ub.enqueue_job('x', '{}')",
  ]) {
    const { failed, text } = await sql(query);
    assert.equal(failed, true, `${query}: ${text}`);
  }
  // Those that end the transaction, or change it, are on their own: nothing comes after them.
  for (const query of ['COMMIT', 'SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE', 'RESET ROLE']) await sql(query);
  assert.equal((await sql('DELETE FROM public.towns')).failed, true);
  assert.equal(await count(), before);
});

test('it sends nothing to the apps that are open: a message leaves only with a transaction that is kept', async () => {
  const heard: string[] = [];
  const { unlisten } = await db.owner.listen('unobase_realtime_live', (message) => void heard.push(message));
  try {
    rows(await sql("SELECT ub.broadcast('room:lobby', 'hello')"));
    rows(await sql("SELECT pg_notify('unobase_realtime_live', 'hello')", 'ada@example.com'));
    await db.owner.notify('unobase_realtime_live', 'the last one');
    while (!heard.includes('the last one')) await sleep(10);
    assert.deepEqual(heard, ['the last one']);
  } finally {
    await unlisten();
  }
});

test('an error of PostgreSQL is its own, with its hint; a slow query is stopped', async () => {
  const { failed, text } = await sql('SELECT nam FROM public.towns');
  assert.equal(failed, true);
  assert.match(text, /column "nam" does not exist/);
  assert.match(text, /Perhaps you meant.*towns\.name/);
  assert.match((await sql('SELECT pg_sleep(60)')).text, /statement timeout/);
});

test('no database: it says how to start it, and goes on once it is there', async () => {
  settings(1);
  try {
    const { failed, text } = await sql('SELECT 1');
    assert.equal(failed, true);
    assert.match(text, /unobase up/);
  } finally {
    settings(db.container.getPort());
  }
  assert.deepEqual(rows(await sql('SELECT 1 AS a')), [{ a: 1 }]);
});

test('an assistant of the protocol before (2025) is served too', async () => {
  const child = spawn(process.execPath, [MAIN, 'mcp'], { cwd: join(root, 'unobase'), stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const answer = async () => JSON.parse((await lines.next()).value as string) as { result: any };
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'old', version: '1' } } });
  assert.equal((await answer()).result.protocolVersion, '2025-06-18');
  send({ method: 'notifications/initialized' });
  send({ id: 2, method: 'tools/call', params: { name: 'run_sql', arguments: { query: 'SELECT 1 AS a' } } });
  assert.match((await answer()).result.content[0].text, /\[\{"a":1\}\]$/);
  child.stdin.end();
  assert.deepEqual(await once(child, 'exit'), [0, null], 'it stops with the assistant');
});

test('started elsewhere than in a project: why, where the assistant shows it', () => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [MAIN, 'mcp'], { cwd: root, encoding: 'utf8', input: '' });
  assert.deepEqual([status, stdout], [1, '']);
  assert.match(stderr, /No unobase\.yaml in/);
});
