/**
 * Links to private files that work without a login, for a while (docs/features/storage.md): who can make one, what it
 * opens, and when it stops. On local disk, with PostgreSQL migrated by Flyway. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import type { Unobase } from '@unobase/core';
import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

let database: Database;
let dir: string;
let server: RunningServer;
let ub: Unobase;
let ana: Awaited<ReturnType<typeof signup>>;
let bob: Awaited<ReturnType<typeof signup>>;

before(async () => {
  database = await startDatabase();
  dir = await mkdtemp(join(tmpdir(), 'unobase-links-'));
  // The functions of a project: a list with its links, and one that shows others' files after a check of its own.
  await database.owner.unsafe(`
    CREATE FUNCTION fn.my_photos() RETURNS TABLE (name text, url text) LANGUAGE sql STABLE AS $$
      SELECT 'photo', ub.temporary_url(id, 60) FROM unnest(string_to_array(current_setting('test.files', true), ',')::uuid[]) id
    $$;
    COMMENT ON FUNCTION fn.my_photos() IS '@method GET';
    CREATE FUNCTION fn.link(file_id uuid, seconds integer) RETURNS text LANGUAGE sql STABLE AS $$
      SELECT ub.temporary_url(file_id, seconds)
    $$;
    CREATE FUNCTION fn.shared_link(file_id uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = pg_catalog AS $$ SELECT ub.temporary_url(file_id, 60) $$;`);
  server = await start({
    env: { ...database.env(), 'apps.api.url': 'https://app.example.com', 'storage.local.path': dir },
    configure: (app, unobase) => {
      ub = unobase;
      app.get('/api/links/:id', async (c) => c.json({ url: await ub.temporaryUrl(c.req.param('id'), 60) }));
      app.get('/api/shared-links/:id', async (c) =>
        c.json({ url: await ub.db.asSystem(() => ub.temporaryUrl(c.req.param('id'), 60)) }));
    },
  });
  [ana, bob] = [await signup(), await signup()];
});

after(async () => {
  await server?.close();
  await database?.stop();
  await rm(dir, { recursive: true, force: true });
});

const local = (path: string) => `http://localhost:${server.port}${path}`;

async function signup() {
  const response = await fetch(local('/api/auth/sign-up/email'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${randomUUID()}@example.com`, password: 'correct horse battery', name: '' }),
  });
  const headers = { Authorization: `Bearer ${response.headers.get('set-auth-token')!}` };
  const upload = async ({ content = 'hello', type = 'text/plain', name = 'hello.txt', isPublic = false } = {}) => {
    const form = new FormData();
    form.append('file', new Blob([content], { type }), name);
    if (isPublic) form.append('public', 'true');
    return ((await (await fetch(local('/api/storage/files'), { method: 'POST', headers, body: form })).json()) as { id: string }).id;
  };
  const link = async (id: string, path = '/api/links') =>
    ((await (await fetch(local(`${path}/${id}`), { headers })).json()) as { url: string | null }).url;
  const rpc = async (name: string, args: object) => {
    const response = await fetch(local(`/api/rpc/${name}`), {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  const remove = (id: string) => fetch(local(`/api/storage/files/${id}`), { method: 'DELETE', headers });
  return { headers, upload, link, rpc, remove };
}

/** Opens a link as anyone who has it: no login. It starts with the address people use, here answered by the test's port. */
function open(link: string | null, init?: RequestInit): Promise<Response> {
  assert.ok(link?.startsWith('https://app.example.com/api/storage/temporary/'), String(link));
  const { pathname, search } = new URL(link!);
  return fetch(local(pathname + search), init);
}

test('a link opens a private file without a login: whole, or a part, with its name', async () => {
  const id = await ana.upload({ name: 'facture é.txt' });
  const link = await ana.link(id);
  const response = await open(link);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'hello');
  assert.equal(response.headers.get('Content-Type'), 'text/plain');
  assert.match(response.headers.get('Content-Disposition')!, /^attachment; .*filename\*=UTF-8''facture%20%C3%A9\.txt$/);
  const part = await open(link, { headers: { Range: 'bytes=1-3' } });
  assert.deepEqual([part.status, await part.text()], [206, 'ell']);
  assert.equal((await open(link, { method: 'HEAD' })).headers.get('Content-Length'), '5');
  // The page that shows it may have a session that ended: the link doesn't need one.
  assert.equal((await open(link, { headers: { Authorization: 'Bearer ended' } })).status, 200);
});

test("the browser revalidates the file and its contents can't run on the backend's origin", async () => {
  const id = await ana.upload({ content: '<script>alert(1)</script>', type: 'text/html', name: 'page.html' });
  const link = await ana.link(id);
  const { headers } = await open(link);
  assert.equal(headers.get('Cache-Control'), 'private, no-cache');
  assert.equal(headers.get('X-Content-Type-Options'), 'nosniff');
  assert.match(headers.get('Content-Security-Policy')!, /sandbox/);
  const revalidate = () => open(link, { headers: { 'If-None-Match': headers.get('ETag')! } });
  const cached = await revalidate();
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.get('Cache-Control'), 'private, no-cache');
  assert.equal((await ana.remove(id)).status, 204);
  assert.equal((await revalidate()).status, 404);
});

test('time spent earlier in a transaction does not count against the link', async () => {
  const id = await ana.upload();
  await ub.db.asSystem(async (sql) => {
    // Cross a whole second, then check the deadline against the database clock before issuing the link.
    await sql`SELECT pg_sleep(1)`;
    const [row] = await sql`SELECT ceil(extract(epoch FROM clock_timestamp()))::bigint AS earliest`;
    const link = await ub.temporaryUrl(id, 60);
    assert.ok(link);
    assert.ok(Number(new URL(link).searchParams.get('until')) >= row!.earliest + 60);
  });
});

test('it stops at its time, and with the file', async () => {
  const [id, other] = [await ana.upload(), await ana.upload()];
  const link = (await ana.rpc('link', { file_id: id, seconds: 1 })).body as string;
  assert.equal((await open(link)).status, 200);
  const lasting = await ana.link(other);
  await new Promise((resolve) => setTimeout(resolve, 2100));
  const late = await open(link);
  assert.deepEqual([late.status, ((await late.json()) as { error: string }).error], [404, 'not_found']);
  assert.equal((await open(lasting)).status, 200);
  assert.equal((await ana.remove(other)).status, 204);
  assert.equal((await open(lasting)).status, 404);
});

test('nobody can write one: another file, a later time, another signature, or none', async () => {
  const [id, other] = [await ana.upload(), await ana.upload()];
  const link = new URL((await ana.link(id))!);
  const changed = (change: (url: URL) => void) => {
    const url = new URL(link);
    change(url);
    return open(url.href);
  };
  const until = Number(link.searchParams.get('until'));
  for (const change of [
    (url: URL) => { url.pathname = url.pathname.replace(id, other); },
    (url: URL) => { url.searchParams.set('until', String(until + 1)); },
    (url: URL) => { url.searchParams.set('until', '99999999999999999999'); },
    (url: URL) => { url.searchParams.set('until', 'tomorrow'); },
    (url: URL) => { url.searchParams.delete('until'); },
    (url: URL) => { url.searchParams.set('signature', 'a'.repeat(64)); },
    (url: URL) => { url.searchParams.set('signature', ''); },
    (url: URL) => { url.searchParams.delete('signature'); },
    (url: URL) => { url.pathname = url.pathname.replace(id, 'nothing'); },
  ]) {
    assert.equal((await changed(change)).status, 404, String(change));
  }
  assert.equal((await open(link.href)).status, 200);
});

test("only of the caller's own files; for others', the code says that it checked", async () => {
  const id = await ana.upload();
  assert.equal(await bob.link(id), null);
  assert.deepEqual(await bob.rpc('link', { file_id: id, seconds: 60 }), { status: 200, body: null });
  assert.equal(await ana.link(randomUUID()), null);
  // As the application (Node), or as the function's owner (SQL).
  assert.equal((await open(await bob.link(id, '/api/shared-links'))).status, 200);
  assert.equal((await open((await bob.rpc('shared_link', { file_id: id })).body)).status, 200);
});

test('in SQL too, with the rows of a list: read only, as GET runs it', async () => {
  const id = await ana.upload();
  await database.owner.unsafe(`ALTER FUNCTION fn.my_photos() SET test.files = '${id}'`);
  const response = await fetch(local('/api/rpc/my_photos'), { headers: ana.headers });
  assert.equal(response.status, 200);
  const [row] = (await response.json()) as { name: string; url: string }[];
  assert.equal(await (await open(row!.url)).text(), 'hello');
});

test('a public file has one too; and how long is asked for', async () => {
  const id = await ana.upload({ isPublic: true });
  assert.equal(await (await open(await ana.link(id))).text(), 'hello');
  for (const seconds of [0, -1, null]) {
    const refused = await ana.rpc('link', { file_id: id, seconds });
    assert.equal(refused.status, 400, String(seconds));
    assert.match(refused.body.message, /how many seconds/);
  }
});

test('another key: no link made before opens anything', async () => {
  const id = await ana.upload();
  const link = await ana.link(id);
  const etag = (await open(link)).headers.get('ETag')!;
  await database.owner`UPDATE ub.storage_key SET key = DEFAULT`;
  assert.equal((await open(link)).status, 404);
  assert.equal((await open(link, { headers: { 'If-None-Match': etag } })).status, 404);
  assert.equal((await open(await ana.link(id))).status, 200);
});
