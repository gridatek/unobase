/**
 * The files' contents follow their rows (docs/features/storage.md): removed with them, whoever deletes them, again until
 * the storage answers; an upload that fails leaves nothing. On local disk, with PostgreSQL migrated by Flyway. Needs
 * Docker. The endpoints are tested in core/test/endpoints.it.ts, S3 in s3.it.ts.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

let database: Database;
let dir: string;
let server: RunningServer;

before(async () => {
  database = await startDatabase();
});

after(async () => {
  await database?.stop();
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'unobase-storage-'));
  server = await startServer();
});

afterEach(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

const startServer = () =>
  start({
    env: { ...database.env(), 'backend.port': '0', 'storage.local.path': dir, 'storage.max-file-size-mb': '1' },
  });

const url = (path: string) => `http://localhost:${server.port}${path}`;

async function signup() {
  const response = await fetch(url('/api/auth/sign-up/email'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${randomUUID()}@example.com`, password: 'correct horse battery', name: '' }),
  });
  const { user } = (await response.json()) as { user: { id: string } };
  const token = response.headers.get('set-auth-token')!;
  const call = (method: string, path: string, body?: FormData) =>
    fetch(url(path), { method, headers: { Authorization: `Bearer ${token}` }, ...(body && { body }) });
  const send = (isPublic = false) => {
    const form = new FormData();
    form.append('file', new Blob(['hello'], { type: 'text/plain' }), 'hello.txt');
    if (isPublic) form.append('public', 'true');
    return call('POST', '/api/storage/files', form);
  };
  const upload = async (isPublic = false) => (await (await send(isPublic)).json()) as { id: string; path: string };
  return { id: user.id, token, call, send, upload };
}

/** The contents in the storage: private files, then public ones. */
const contents = async () => {
  const names = async (folder: string) => (await readdir(folder).catch(() => [])).filter((name) => name !== 'public');
  return [...(await names(dir)), ...(await names(join(dir, 'public')))];
};

async function waitFor(what: string, check: () => Promise<boolean>): Promise<void> {
  const end = Date.now() + 5000;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

test('a file deleted while the storage fails: gone for its owner, its content once the storage is back', async (t) => {
  const error = t.mock.method(console, 'error', () => undefined);
  const user = await signup();
  const [stuck, other] = [await user.upload(true), await user.upload()];
  // A folder in its place: it can't be removed as a file.
  const at = join(dir, 'public', stuck.path);
  await rm(at);
  await mkdir(join(at, 'x'), { recursive: true });

  assert.equal((await user.call('DELETE', `/api/storage/files/${stuck.id}`)).status, 204);
  assert.equal((await fetch(url(`/api/storage/public/${stuck.path}`))).status, 404);
  await waitFor('the failure in the log', async () => error.mock.callCount() > 0);
  assert.match(String(error.mock.calls[0]!.arguments[0]), /1 deleted file.* still in the storage/);
  // It doesn't keep the others.
  assert.equal((await user.call('DELETE', `/api/storage/files/${other.id}`)).status, 204);
  await waitFor('the other content', async () => !(await contents()).includes(other.path));
  assert.deepEqual(await contents(), [stuck.path]);

  await rm(at, { recursive: true });
  await writeFile(at, 'hello');
  await database.owner`UPDATE ub.deleted_files SET remove_at = now()`; // skip the minute
  await database.owner`SELECT pg_notify('unobase_deleted_files', '')`;
  await waitFor('its content', async () => (await contents()).length === 0);
  await waitFor('its row', async () => (await database.owner`SELECT 1 FROM ub.deleted_files`).length === 0);
});

test('files deleted in SQL, alone or with their user: their contents go too', async () => {
  const user = await signup();
  const [first] = [await user.upload(), await user.upload(), await user.upload(true)];
  await database.owner`DELETE FROM ub.files WHERE id = ${first.id}`;
  await waitFor('the first content', async () => (await contents()).length === 2);
  await database.owner`DELETE FROM ub.users WHERE id = ${user.id}`;
  await waitFor('the others', async () => (await contents()).length === 0);
});

test('files deleted while no backend runs: their contents go when one starts', async () => {
  const user = await signup();
  for (let i = 0; i < 25; i++) await user.upload(); // more than are removed at once
  await server.close();
  await database.owner`DELETE FROM ub.users WHERE id = ${user.id}`;
  assert.equal((await contents()).length, 25);
  server = await startServer();
  await waitFor('the contents', async () => (await contents()).length === 0);
});

test("storage.type: local, a folder the backend can't write in: it doesn't start, and says which", async () => {
  // A file where a folder should be: the same on every system. A folder of another account's: tools/deploy-guide.ts.
  await writeFile(join(dir, 'taken'), '');
  const folder = join(dir, 'taken', 'storage');
  await assert.rejects(
    start({ env: { ...database.env(), 'storage.local.path': folder } }),
    (e: Error) => e.message.includes('storage.local.path') && e.message.includes(folder) && /volume|s3/.test(e.message),
  );
  // One it can make later: nothing made before the first upload.
  const later = join(dir, 'not-yet', 'storage');
  await (await start({ env: { ...database.env(), 'storage.local.path': later } })).close();
  assert.deepEqual(await readdir(dir), ['taken']);
});

test('an upload the storage fails to keep: a 500, and nothing left of it', async (t) => {
  t.mock.method(console, 'error', () => undefined);
  const user = await signup();
  const put = server.storage!.put.bind(server.storage);
  t.mock.method(server.storage!, 'put', async (...file: Parameters<typeof put>) => {
    await put(...file);
    throw new Error('disk full');
  });
  assert.equal((await user.send()).status, 500);
  assert.deepEqual(await contents(), []);
  assert.deepEqual(await (await user.call('GET', '/api/storage/files')).json(), []);
});

test('an upload is given to the storage as it was received, not copied again', async (t) => {
  const user = await signup();
  const put = t.mock.method(server.storage!, 'put');
  await user.upload();
  const [, content] = put.mock.calls[0]!.arguments;
  assert.ok(content instanceof Blob);
  assert.equal(await content.text(), 'hello');
});

test('an upload over the limit without its size said first: refused all the same', async () => {
  const user = await signup();
  const answer = await new Promise<{ status?: number; body: string }>((resolve, reject) => {
    const req = request(
      url('/api/storage/files'),
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${user.token}`, 'Content-Type': 'multipart/form-data; boundary=x' },
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode, body }));
      },
    );
    req.on('error', reject);
    req.write('--x\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\n\r\n');
    for (let i = 0; i < 48; i++) req.write('x'.repeat(64 * 1024)); // 3 MB, without a Content-Length
    req.end('\r\n--x--\r\n');
  });
  assert.equal(answer.status, 413);
  assert.deepEqual(JSON.parse(answer.body), {
    error: 'payload_too_large',
    message: 'The file is too large (at most 1 MB)',
  });
  assert.deepEqual(await contents(), []);
});

test("a user's files and their list: never kept by a shared cache", async () => {
  const user = await signup();
  const { id } = await user.upload();
  for (const path of [`/api/storage/files/${id}`, '/api/storage/files']) {
    const { headers } = await user.call('GET', path);
    assert.equal(headers.get('cache-control'), 'private', path);
    assert.match(headers.get('vary') ?? '', /Cookie, Authorization/, path);
  }
});

test('a public file is found by its path without reading the whole table', async () => {
  const plan = await database.owner.begin(async (sql) => {
    await sql`SET LOCAL enable_seqscan = off`; // an empty table is read whole
    return sql`EXPLAIN SELECT id FROM ub.files WHERE path = 'a' AND public`;
  });
  assert.match(JSON.stringify(plan), /Index Cond/);
});
