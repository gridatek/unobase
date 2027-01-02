/**
 * The files' contents follow their rows (docs/features/storage.md): removed with them, whoever deletes them, again until
 * the storage answers; an upload that fails leaves nothing, whatever fails and when. On local disk, or a small S3 of the
 * test's own, with PostgreSQL migrated by Flyway. Needs Docker. The endpoints are tested in core/test/endpoints.it.ts, S3 in s3.it.ts.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { type AddressInfo, connect, createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';

import sharp from 'sharp';
import { ApiError, type FeatureContext } from '@unobase/core';
import { allFeatures, type Database, type RunningServer, start, startDatabase } from '@unobase/testing';
import { type BucketFile, storage } from '../src/index.ts';
import { MY_FILES } from '../src/routes.ts';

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

const startServer = (env: Record<string, string> = {}) =>
  start({
    env: { ...database.env(), port: '0', 'storage.local.path': dir, 'storage.max-file-size-mb': '1', ...env },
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
  const call = (method: string, path: string, body?: FormData, headers: Record<string, string> = {}) =>
    fetch(url(path), { method, headers: { Authorization: `Bearer ${token}`, ...headers }, ...(body && { body }) });
  const send = (isPublic = false) => {
    const form = new FormData();
    form.append('file', new Blob(['hello'], { type: 'text/plain' }), 'hello.txt');
    if (isPublic) form.append('public', 'true');
    return call('POST', '/api/storage/files', form);
  };
  const upload = async (isPublic = false) => (await (await send(isPublic)).json()) as { id: string; path: string };
  return { id: user.id, token, call, send, upload };
}

async function withBuckets() {
  await server.close();
  const configured = storage({ buckets: {
    avatars: { public: true, temporary: true, image: { width: 64, height: 64 } },
    products: { public: true, temporary: true, image: { width: 800, thumbnail: 200 } },
    admin: { role: 'admin' },
    receipts: { temporary: true, maxFileSizeMb: 1, allowedTypes: ['Application/PDF'] },
  } });
  server = await start({
    env: {
      ...database.env(), port: '0', 'storage.local.path': dir, 'storage.max-file-size-mb': '2',
      'storage.public-url': 'https://cdn.example.com/files/',
    },
    features: allFeatures().map(feature => feature.name === 'storage' ? configured : feature),
  });
  const user = await signup();
  const upload = (bucket: string, type: string, bytes: Uint8Array | string, visibility?: boolean) => {
    const form = new FormData();
    form.set('bucket', bucket);
    form.set('file', new Blob([typeof bytes === 'string' ? bytes : new Uint8Array(bytes)], { type }), 'file');
    if (visibility !== undefined) form.set('public', String(visibility));
    return user.call('POST', '/api/storage/files', form);
  };
  return { user, upload };
}

test('my files, 100 at a time: the newest first, then the older ones, none twice nor missed', async () => {
  const [user, other] = [await signup(), await signup()];
  await Promise.all([user.upload(), other.upload()]);
  // Three of each time, a microsecond apart: a time alone, or in milliseconds, wouldn't say where a page ends.
  await database.owner`
    INSERT INTO ub.files (owner_id, name, path, store, size, content_type, created_at)
    SELECT owner_id, name, gen_random_uuid(), store, size, content_type, now() - interval '1 day' - (n / 3) * interval '1 microsecond'
    FROM ub.files, generate_series(1, 204) n WHERE owner_id = ${user.id}`;
  const mine = (await database.owner<{ id: string }[]>`
    SELECT id FROM ub.files WHERE owner_id = ${user.id} ORDER BY created_at DESC, id DESC`).map(({ id }) => id);
  const page = async (before?: string | null) => {
    const response = await user.call('GET', `/api/storage/files${before ? `?before=${encodeURIComponent(before)}` : ''}`);
    assert.equal(response.status, 200);
    const { files, older } = (await response.json()) as { files: { id: string }[]; older: string | null };
    return { ids: files.map(({ id }) => id), older };
  };
  const first = await page();
  assert.deepEqual(first.ids, mine.slice(0, 100));
  // The last one shown is deleted meanwhile: the next ones are the same.
  await user.call('DELETE', `/api/storage/files/${first.ids.at(-1)}`);
  const second = await page(first.older);
  assert.deepEqual(second.ids, mine.slice(100, 200));
  assert.deepEqual(await page(second.older), { ids: mine.slice(200), older: null });

  // As many as a page holds: no other one.
  await database.owner`DELETE FROM ub.files WHERE id IN ${database.owner(mine.slice(0, 105))}`;
  assert.deepEqual(await page(), { ids: mine.slice(105), older: null });

  const at = (time: string) => `${time}_${mine[0]}`;
  for (const before of ['1', mine[0]!, at('2026-99-99T00:00:00Z'), at('2026-02-30T00:00:00Z'), at('0000-01-01T00:00:00Z'), at('2026-01-01T24:00:00Z'), `${first.older}_1`]) {
    const refused = await user.call('GET', `/api/storage/files?before=${before}`);
    assert.deepEqual([refused.status, ((await refused.json()) as { error: string }).error], [400, 'invalid_before'], before);
  }

  // Nothing left for the other tests.
  await database.owner`DELETE FROM ub.files WHERE owner_id = ${user.id}`;
  await waitFor('the removals', async () => (await database.owner`SELECT 1 FROM ub.deleted_files`).length === 0);
});

test('a referenced expired upload cannot block other expirations or ordinary file deletion', async () => {
  const { upload } = await signup();
  const [blocked, expired, deleted] = await Promise.all([upload(), upload(), upload()]);
  await database.owner`CREATE TABLE public.receipts (file_id uuid REFERENCES ub.files)`;
  try {
    await database.owner`INSERT INTO public.receipts VALUES (${blocked.id})`;
    await database.owner.begin(async sql => {
      await sql`UPDATE ub.files SET expires_at = now() - interval '2 hours' WHERE id = ${blocked.id}`;
      await sql`UPDATE ub.files SET expires_at = now() - interval '1 hour' WHERE id = ${expired.id}`;
      await sql`DELETE FROM ub.files WHERE id = ${deleted.id}`;
    });
    await waitFor('both unreferenced files', async () => (await contents()).length === 1);
    assert.deepEqual(await contents(), [blocked.path]);
  } finally {
    await database.owner`DROP TABLE public.receipts`;
  }
  await removeNow();
  await waitFor('the released file', async () => (await contents()).length === 0);
});

test('one expiration sweep reports a single count and first error across batches', async (t) => {
  const { id } = await signup();
  const error = t.mock.method(console, 'error', () => undefined);
  await database.owner`CREATE TABLE public.saved_files (file_id uuid REFERENCES ub.files)`;
  try {
    await database.owner`
      WITH uploads AS (
        INSERT INTO ub.files (owner_id, name, path, store, size, content_type, expires_at)
        SELECT ${id}, 'file', gen_random_uuid(), 'local', 1, 'text/plain', now() FROM generate_series(1, 21)
        RETURNING id)
      INSERT INTO public.saved_files SELECT id FROM uploads`;
    await removeNow();
    await waitFor('the expiration summary', async () => error.mock.callCount() > 0);
    assert.equal(error.mock.callCount(), 1);
    assert.match(String(error.mock.calls[0]!.arguments[0]), /21 expired files.*saved_files_file_id_fkey/);
  } finally {
    await database.owner`DROP TABLE public.saved_files`;
    await database.owner`DELETE FROM ub.users WHERE id = ${id}`;
  }
});

test("a private file for others too: who the bucket's rule lets in, as the one who asks", async (t) => {
  await database.owner.unsafe(`
    CREATE TABLE public.letters (file_id uuid NOT NULL REFERENCES ub.files ON DELETE CASCADE, reader_id uuid NOT NULL);
    ALTER TABLE public.letters ENABLE ROW LEVEL SECURITY;
    CREATE POLICY my_letters ON public.letters FOR SELECT USING (reader_id = ub.user_id());
    GRANT SELECT ON public.letters TO ub_caller;
    CREATE TABLE public.secret_salaries (file_id uuid);
    REVOKE ALL ON public.secret_salaries FROM ub_caller`);
  t.after(() => database.owner`DROP TABLE public.letters, public.secret_salaries`);
  const asked: BucketFile[] = [];
  const answers: Record<string, () => unknown> = {
    role: () => { throw new ApiError(403, 'forbidden', 'Not you'); },
    broken: () => { throw new Error('a bug in the rule'); },
    truthy: () => 'yes',
    chosen: () => { throw new ApiError(409, 'conflict', 'Not signed yet'); },
  };
  // The rule's mistakes, in its SQL: PostgreSQL's codes would be a 403, 400s and a 404 in a function the app calls.
  const mistakes: Record<string, string> = {
    'no-grant': 'SELECT 1 FROM public.secret_salaries',
    'bad-value': "SELECT 'secret_salaries'::uuid",
    raise: "DO $$ BEGIN RAISE EXCEPTION 'secret_salaries'; END $$",
    'no-row': "DO $$ BEGIN RAISE EXCEPTION 'secret_salaries' USING ERRCODE = 'P0002'; END $$",
  };
  await server.close();
  const configured = storage({
    buckets: {
      letters: {
        authorize: async (file, ub) => {
          asked.push(file);
          const found = await ub.db.transaction((sql) => sql`SELECT 1 FROM public.letters WHERE file_id = ${file.id}`);
          return found.length > 0;
        },
      },
      sql: { authorize: (_file, ub) => ub.db.transaction((sql) => sql`SELECT ub.has_role_or_throw('agent')`).then(() => true) },
      ...Object.fromEntries(Object.entries(answers).map(([name, answer]) => [name, { authorize: answer as () => boolean }])),
      ...Object.fromEntries(
        Object.entries(mistakes).map(([name, query]) => [
          name,
          { authorize: (_file: BucketFile, ub: FeatureContext) => ub.db.transaction((sql) => sql.unsafe(query)).then(() => true) },
        ]),
      ),
      mine: {},
    },
  });
  server = await start({
    env: { ...database.env(), port: '0', 'storage.local.path': dir },
    features: allFeatures().map((feature) => (feature.name === 'storage' ? configured : feature)),
  });
  const [ada, bob, eve] = [await signup(), await signup(), await signup()];
  const upload = async (bucket: string) => {
    const form = new FormData();
    form.set('bucket', bucket);
    form.set('file', new Blob(['hello'], { type: 'text/html' }), 'letter.html');
    const response = await ada.call('POST', '/api/storage/files', form);
    assert.equal(response.status, 201);
    return (await response.json()) as { id: string; createdAt: string };
  };
  const letter = await upload('letters');
  const path = `/api/storage/files/${letter.id}`;
  const status = async (who: typeof ada, method = 'GET', headers = {}) => (await who.call(method, path, undefined, headers)).status;

  // Not named in a letter yet: as if there were no file. Its owner never needs the rule.
  assert.deepEqual([await status(ada), await status(bob)], [200, 404]);
  assert.deepEqual(asked, [
    { id: letter.id, name: 'letter.html', size: 5, contentType: 'text/html', bucket: 'letters', ownerId: ada.id, createdAt: letter.createdAt },
  ]);

  await database.owner`INSERT INTO public.letters VALUES (${letter.id}, ${bob.id})`;
  const read = await bob.call('GET', path);
  assert.deepEqual([read.status, await read.text()], [200, 'hello']);
  assert.equal(read.headers.get('cache-control'), 'private');
  // It is someone else's: it never runs as a page of the app.
  assert.match(read.headers.get('content-disposition') ?? '', /^attachment/);
  assert.equal(read.headers.get('x-content-type-options'), 'nosniff');
  assert.match(read.headers.get('content-security-policy') ?? '', /sandbox/);
  const etag = read.headers.get('etag')!;
  assert.deepEqual([await status(bob, 'HEAD'), await status(bob, 'GET', { Range: 'bytes=1-2' })], [200, 206]);
  assert.equal(await status(bob, 'GET', { 'If-None-Match': etag }), 304);
  for (const headers of [{}, { 'If-None-Match': etag }, { Range: 'bytes=0-1' }]) assert.equal(await status(eve, 'GET', headers), 404);
  assert.equal(await status(eve, 'HEAD'), 404);
  assert.equal((await fetch(url(path))).status, 401);

  // To read, only: it stays its owner's.
  assert.equal(await status(bob, 'DELETE'), 404);
  assert.deepEqual(((await (await bob.call('GET', '/api/storage/files')).json()) as { files: unknown[] }).files, []);
  await database.owner`DELETE FROM public.letters`;
  assert.equal(await status(bob, 'GET', { 'If-None-Match': etag }), 404);

  // Only true lets in: a refusal is a 404 too, and a bug isn't a way in.
  const error = t.mock.method(console, 'error', () => undefined);
  const others = await Promise.all(['sql', 'role', 'truthy', 'mine', 'chosen', 'broken'].map(async (bucket) => {
    const { id } = await upload(bucket);
    return [bucket, (await bob.call('GET', `/api/storage/files/${id}`)).status];
  }));
  assert.deepEqual(Object.fromEntries(others), { sql: 404, role: 404, truthy: 404, mine: 404, chosen: 409, broken: 500 });
  const logged = () => error.mock.calls.map((call) => call.arguments.join(' ')).join('\n');
  assert.match(logged(), /a bug in the rule/);

  // Its SQL's errors are its own too: what they say is for the log, not for who asks.
  for (const bucket of Object.keys(mistakes)) {
    error.mock.resetCalls();
    const { id } = await upload(bucket);
    const answer = await bob.call('GET', `/api/storage/files/${id}`);
    const { requestId, ...body } = (await answer.json()) as { requestId?: string };
    assert.deepEqual([answer.status, body], [500, { error: 'internal_error', message: 'Internal error' }], bucket);
    assert.ok(logged().includes(`(request ${requestId})`), bucket);
    assert.match(logged(), new RegExp(`"${bucket}"[^]*secret_salaries`), bucket);
  }
});

test("a bucket's rule that could not work stops the startup", () => {
  const authorize = () => true;
  assert.throws(() => storage({ buckets: { photos: { public: true, authorize } } }), /"photos".*public.*authorize/);
  assert.throws(() => storage({ buckets: { photos: { authorize: true as never } } }), /"photos".*authorize must be a function/);
});

test('a PDF matches the bucket rule regardless of its case', async () => {
  const { upload } = await withBuckets();
  assert.equal((await upload('receipts', 'application/pdf', 'receipt')).status, 201);
  assert.equal((await upload('receipts', 'application/pdfx', 'other')).status, 415);
});

test('bucket rules are enforced on the server before writing anything', async () => {
  const { user, upload } = await withBuckets();
  assert.equal((await user.send(true)).status, 400);
  assert.equal((await upload('constructor', 'text/plain', 'x')).status, 400);
  assert.equal((await upload('admin', 'text/plain', 'x')).status, 403);
  assert.equal((await upload('receipts', 'application/pdf', 'x', true)).status, 400);
  assert.equal((await upload('receipts', 'image/png', 'x')).status, 415);
  assert.equal((await upload('receipts', 'application/pdf', new Uint8Array(1024 * 1024 + 1))).status, 413);
  assert.equal((await upload('avatars', 'image/png', 'a picture')).status, 415);
  assert.equal((await upload('avatars', 'image/png', Buffer.from('89504e470d0a1a0a', 'hex'))).status, 415);
  assert.deepEqual(await contents(), []);
});

test('HEAD checks ownership and returns file headers without opening a download stream', async (t) => {
  const owner = await signup();
  const other = await signup();
  const file = await owner.upload();
  const path = '/api/storage/files/' + file.id;
  const get = t.mock.method(server.storage, 'get');
  assert.equal((await other.call('HEAD', path)).status, 404);
  assert.equal((await fetch(url('/api/storage/public/' + file.path), { method: 'HEAD' })).status, 404);
  const head = await owner.call('HEAD', path);
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.equal(get.mock.callCount(), 0);
  const download = await owner.call('GET', path);
  assert.equal(await download.text(), 'hello');
  for (const header of ['content-length', 'content-type', 'content-disposition', 'cache-control', 'vary']) {
    assert.equal(head.headers.get(header), download.headers.get(header), header);
  }
  await rm(join(dir, file.path));
  const missing = await owner.call('HEAD', path);
  assert.equal(missing.ok, false);
  assert.equal(missing.status, (await owner.call('GET', path)).status);
});

test('a part of a file, for a video player or a download that goes on: private and public', async () => {
  const owner = await signup();
  for (const isPublic of [false, true]) {
    const file = await owner.upload(isPublic);
    const path = isPublic ? '/api/storage/public/' + file.path : '/api/storage/files/' + file.id;
    const get = (headers: Record<string, string> = {}, method = 'GET') => owner.call(method, path, undefined, headers);

    const whole = await get();
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get('accept-ranges'), 'bytes');
    assert.equal(await whole.text(), 'hello');

    for (const [range, part, place] of [
      ['bytes=0-1', 'he', '0-1'], // Safari's first request
      ['bytes=1-', 'ello', '1-4'],
      ['bytes=-2', 'lo', '3-4'],
      ['bytes=3-99', 'lo', '3-4'],
      ['bytes=-99', 'hello', '0-4'],
    ] as const) {
      const answer = await get({ Range: range });
      assert.equal(answer.status, 206, range);
      assert.equal(await answer.text(), part, range);
      assert.equal(answer.headers.get('content-range'), `bytes ${place}/5`, range);
      assert.equal(answer.headers.get('content-length'), String(part.length), range);
      for (const header of ['content-type', 'content-disposition', 'cache-control', 'vary', 'content-security-policy', 'etag']) {
        assert.equal(answer.headers.get(header), whole.headers.get(header), header);
      }
    }
    // Several parts, another unit, or not a range: the whole file, as HTTP allows.
    for (const range of ['bytes=0-0,2-3', 'lines=0-1', 'bytes=3-1', 'bytes=-', 'bytes=a-b']) {
      const answer = await get({ Range: range });
      assert.deepEqual([answer.status, await answer.text(), answer.headers.get('content-range')], [200, 'hello', null], range);
    }
    for (const range of ['bytes=5-', 'bytes=-0']) {
      const answer = await get({ Range: range });
      assert.deepEqual([answer.status, answer.headers.get('content-range')], [416, 'bytes */5'], range);
      assert.equal(((await answer.json()) as { error: string }).error, 'range_not_satisfiable');
    }
    // Only a GET has parts.
    const head = await get({ Range: 'bytes=0-1' }, 'HEAD');
    assert.deepEqual([head.status, head.headers.get('content-length')], [200, '5']);
  }
});

test('a file the browser already has: not sent again, and a download goes on only with the same one', async (t) => {
  const owner = await signup();
  const other = await signup();
  for (const isPublic of [false, true]) {
    const file = await owner.upload(isPublic);
    const path = isPublic ? '/api/storage/public/' + file.path : '/api/storage/files/' + file.id;
    const get = (headers: Record<string, string> = {}) => owner.call('GET', path, undefined, headers);
    const first = await get();
    await first.text();
    const etag = first.headers.get('etag')!;
    assert.match(etag, /^"[^"]+"$/);

    const reading = t.mock.method(isPublic ? server.publicStore! : server.storage!, 'get');
    for (const known of [etag, `W/${etag}`, `"another", ${etag}`, '*']) {
      const answer = await get({ 'If-None-Match': known, Range: 'bytes=0-1' });
      assert.deepEqual([answer.status, await answer.text()], [304, ''], known);
      for (const header of ['etag', 'cache-control', 'vary']) {
        assert.equal(answer.headers.get(header), first.headers.get(header), header);
      }
    }
    assert.equal(reading.mock.callCount(), 0);
    for (const another of ['"another"', '"a,*,b"', 'W/*']) {
      const answer = await get({ 'If-None-Match': another });
      assert.deepEqual([answer.status, await answer.text()], [200, 'hello'], another);
    }

    assert.equal(await (await get({ 'If-Range': etag, Range: 'bytes=1-' })).text(), 'ello');
    for (const before of ['"another"', `W/${etag}`, 'Tue, 29 Dec 2026 10:00:00 GMT']) {
      const answer = await get({ 'If-Range': before, Range: 'bytes=1-' });
      assert.deepEqual([answer.status, await answer.text()], [200, 'hello'], before);
    }
    // Not a way to know that someone has a file.
    if (!isPublic) assert.equal((await other.call('GET', path, undefined, { 'If-None-Match': '*' })).status, 404);

    // Its content is lost: said, also to who has it already.
    await rm(join(dir, isPublic ? 'public' : '', file.path));
    for (const method of ['GET', 'HEAD']) {
      for (const headers of [undefined, { 'If-None-Match': etag }]) {
        const lost = await owner.call(method, path, undefined, headers);
        assert.equal(lost.status, 500, `${method} ${JSON.stringify(headers)}`);
        await lost.text();
      }
    }
  }
});

test('an app on another origin asks for a part of a file, and reads which one it got', async () => {
  const origin = 'https://app.example.com';
  await server.close();
  server = await startServer({ 'frontends.web.url': 'http://localhost:10100', 'frontends.dashboard.url': origin });
  const owner = await signup();
  const { id } = await owner.upload();
  const path = `/api/storage/files/${id}`;
  const names = (response: Response, header: string) => (response.headers.get(header) ?? '').toLowerCase().split(', ');

  const asked = ['authorization', 'if-none-match', 'if-range', 'range'];
  const preflight = await fetch(url(path), {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': asked.join(',') },
  });
  assert.equal(preflight.status, 204);
  const allowed = names(preflight, 'access-control-allow-headers');
  assert.deepEqual(asked.filter((name) => !allowed.includes(name)), []);

  for (const [headers, status] of [
    [{}, 200],
    [{ Range: 'bytes=-2' }, 206],
    [{ Range: 'bytes=9-' }, 416],
    [{ 'If-None-Match': '*' }, 304],
  ] as const) {
    const answer = await owner.call('GET', path, undefined, { Origin: origin, ...headers });
    await answer.text();
    assert.equal(answer.status, status);
    assert.equal(answer.headers.get('access-control-allow-origin'), origin);
    assert.deepEqual(names(answer, 'access-control-expose-headers').sort(), ['accept-ranges', 'content-range', 'etag'], String(status));
  }
});

test('a gallery claims both sizes once, survives account deletion and discards abandoned uploads', async (t) => {
  const { user, upload } = await withBuckets();
  const image = await sharp({ create: { width: 1200, height: 600, channels: 3, background: 'red' } }).png().toBuffer();
  const save = async () => {
    const res = await upload('products', 'image/png', image);
    assert.equal(res.status, 201);
    return await res.json() as { id: string; path: string; thumbnailPath: string; url: string; thumbnailUrl: string; bucket: string };
  };
  const file = await save();
  assert.equal(file.bucket, 'products');
  assert.equal(file.url, 'https://cdn.example.com/files/' + file.path);
  assert.equal(file.thumbnailUrl, 'https://cdn.example.com/files/' + file.thumbnailPath);
  const read = (path: string) => fetch(url('/api/storage/public/' + path));
  const get = t.mock.method(server.publicStore!, 'get');
  for (const [path, width] of [[file.path, 800], [file.thumbnailPath, 200]] as const) {
    const before = get.mock.callCount();
    const head = await fetch(url('/api/storage/public/' + path), { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(get.mock.callCount(), before);
    const response = await read(path);
    for (const header of ['content-length', 'content-type', 'cache-control', 'content-security-policy']) {
      assert.equal(head.headers.get(header), response.headers.get(header), header);
    }
    assert.equal(response.headers.get('Content-Type'), 'image/webp');
    const info = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
    assert.deepEqual([info.width, info.height], [width, width / 2]);
  }
  const claim = (bucket: string) => server.db.asUser(user.id, async sql => {
    const [row] = await sql`SELECT ub.claim_upload(${file.id}, ${bucket}, true) AS ok`;
    return row.ok;
  });
  assert.equal(await claim('avatars'), false);
  assert.equal(await claim('products'), true);
  assert.equal(await claim('products'), false);
  assert.equal((await user.call('DELETE', '/api/storage/files/' + file.id)).status, 404);
  const abandoned = await save();
  await database.owner`UPDATE ub.files SET expires_at = now() WHERE id = ${abandoned.id}`;
  await removeNow();
  await waitFor('the abandoned upload', async () => (await contents()).length === 2);
  await database.owner`DELETE FROM ub.users WHERE id = ${user.id}`;
  assert.equal((await read(file.thumbnailPath)).status, 200);
  assert.equal((await read(file.path)).status, 200);
  await database.owner`DELETE FROM ub.files WHERE id = ${file.id}`;
  await waitFor('both sizes', async () => (await contents()).length === 0);
});

/** The contents in the storage: private files, then public ones. */
const contents = async () => {
  const names = async (folder: string) => (await readdir(folder).catch(() => [])).filter((name) => name !== 'public');
  return [...(await names(dir)), ...(await names(join(dir, 'public')))];
};

/** What the minute's wait, or the hour's, comes to. */
async function removeNow() {
  await database.owner`UPDATE ub.deleted_files SET remove_at = now()`;
  await database.owner`SELECT pg_notify('unobase_deleted_files', '')`;
}

/** The database through an address that stops answering: `cutAt` says at which message, sent by the backend or to it. */
async function fragileDatabase(cutAt: (message: string, from: 'backend' | 'database') => boolean) {
  let down = false;
  const { 'db.host': host, 'db.port': port } = database.env();
  const proxy = createTcpServer((backend) => {
    if (down) return void backend.destroy();
    const upstream = connect(Number(port), host);
    const close = () => [backend, upstream].forEach((socket) => socket.destroy());
    const pass = (from: 'backend' | 'database', to: typeof backend) => (chunk: Buffer) => {
      if (!down && !cutAt(chunk.toString('latin1'), from)) return void to.write(chunk);
      down = true;
      close();
    };
    backend.on('data', pass('backend', upstream)).on('error', close).on('close', close);
    upstream.on('data', pass('database', backend)).on('error', close).on('close', close);
  }).listen(0, '127.0.0.1');
  await new Promise((r) => proxy.once('listening', r));
  return {
    env: { 'db.host': '127.0.0.1', 'db.port': String((proxy.address() as AddressInfo).port) },
    repair: () => (down = false),
    stop: () => proxy.close(),
  };
}

/** The database keeps an upload, or refuses it, and the backend doesn't hear of it. */
function uploadAnswerLost() {
  let sent = false;
  return fragileDatabase((message, from) => {
    if (from === 'backend') sent ||= message.includes('INSERT INTO ub.files');
    const lost = sent && from === 'database' && message.includes('INSERT 0 ');
    if (lost) sent = false;
    return lost;
  });
}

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
  assert.match(String(error.mock.calls[0]!.arguments[0]), /1 file\(s\) to remove are still in the storage/);
  // It doesn't keep the others.
  assert.equal((await user.call('DELETE', `/api/storage/files/${other.id}`)).status, 204);
  await waitFor('the other content', async () => !(await contents()).includes(other.path));
  assert.deepEqual(await contents(), [stuck.path]);

  await rm(at, { recursive: true });
  await writeFile(at, 'hello');
  await removeNow();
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
  assert.deepEqual(await (await user.call('GET', '/api/storage/files')).json(), { files: [], older: null });

  // It fails to remove it too: later.
  const removing = t.mock.method(server.storage!, 'delete', () => Promise.reject(new Error('disk error')));
  assert.equal((await user.send()).status, 500);
  assert.equal((await contents()).length, 1);
  removing.mock.restore();
  await removeNow();
  await waitFor('its content to go', async () => (await contents()).length === 0);
});

test("an upload the database keeps, without the backend hearing of it: its content stays", async (t) => {
  t.mock.method(console, 'error', () => undefined);
  const fragile = await uploadAnswerLost();
  await server.close();
  server = await startServer(fragile.env);
  try {
    const user = await signup();
    assert.ok((await user.send()).status >= 500);
    fragile.repair();
    await waitFor('the database', async () => (await fetch(url('/api/health'))).status === 200);
    const [file] = ((await (await user.call('GET', '/api/storage/files')).json()) as { files: { id: string }[] }).files;
    await removeNow();
    await new Promise((r) => setTimeout(r, 300)); // whatever would be removed
    const download = await user.call('GET', `/api/storage/files/${file!.id}`);
    assert.deepEqual([download.status, await download.text()], [200, 'hello']);
  } finally {
    await server.close();
    fragile.stop();
  }
});

test('an upload the database is lost for, a public one: its content goes later, whichever backend runs', async (t) => {
  t.mock.method(console, 'error', () => undefined);
  const fragile = await fragileDatabase((message, from) => from === 'backend' && message.includes('INSERT INTO ub.files'));
  await server.close();
  server = await startServer(fragile.env);
  try {
    const user = await signup();
    assert.ok((await user.send(true)).status >= 500);
    assert.equal((await contents()).length, 1);
  } finally {
    await server.close();
    fragile.stop();
  }
  server = await startServer();
  await removeNow();
  await waitFor('its content to go', async () => (await contents()).length === 0);
});

test('an upload so long that the removal of its content has begun: refused, not a file without content', async (t) => {
  t.mock.method(console, 'error', () => undefined);
  const user = await signup();
  const remove = server.storage!.delete.bind(server.storage);
  let refused!: () => void;
  const answered = new Promise<void>((r) => (refused = r));
  const removing = t.mock.method(server.storage!, 'delete', (key: string) => answered.then(() => remove(key)));
  const put = server.storage!.put.bind(server.storage);
  t.mock.method(server.storage!, 'put', async (...file: Parameters<typeof put>) => {
    await put(...file);
    await removeNow();
    await waitFor('the removal', async () => removing.mock.callCount() === 1);
  });
  const { status } = await user.send();
  refused();
  assert.equal(status, 500);
  await waitFor('its content to go', async () => (await contents()).length === 0);
  assert.deepEqual(await (await user.call('GET', '/api/storage/files')).json(), { files: [], older: null });
});

test('an upload so long that its content comes after its removal: refused, and removed again', async (t) => {
  t.mock.method(console, 'error', () => undefined);
  const user = await signup();
  const put = server.storage!.put.bind(server.storage);
  t.mock.method(server.storage!, 'put', async (...file: Parameters<typeof put>) => {
    await removeNow();
    await waitFor('the removal', async () => (await database.owner`SELECT 1 FROM ub.deleted_files WHERE path = ${file[0]}`).length === 0);
    await put(...file);
  });
  assert.equal((await user.send()).status, 500);
  await removeNow();
  await waitFor('its content to go', async () => (await contents()).length === 0);
});

test("an upload whose content comes after its removal, without the backend hearing the database's answer: removed again", async (t) => {
  t.mock.method(console, 'error', () => undefined);
  const fragile = await uploadAnswerLost();
  await server.close();
  server = await startServer(fragile.env);
  try {
    const user = await signup();
    const put = server.publicStore!.put.bind(server.publicStore);
    t.mock.method(server.publicStore!, 'put', async (...file: Parameters<typeof put>) => {
      await removeNow();
      await waitFor('the removal', async () => (await database.owner`SELECT 1 FROM ub.deleted_files WHERE path = ${file[0]}`).length === 0);
      await put(...file);
    });
    assert.ok((await user.send(true)).status >= 500);
    assert.equal((await contents()).length, 1);
  } finally {
    await server.close();
    fragile.stop();
  }
  server = await startServer();
  await waitFor('its content to go', async () => (await contents()).length === 0);
});

test('files moved while a content is being removed: the one in the new storage goes too', async (t) => {
  const user = await signup();
  const { id, path } = await user.upload();
  const remove = server.storage!.delete.bind(server.storage);
  let go!: () => void;
  const moved = new Promise<void>((r) => (go = r));
  const removing = t.mock.method(server.storage!, 'delete', (key: string) => moved.then(() => remove(key)));
  await user.call('DELETE', `/api/storage/files/${id}`);
  await waitFor('the removal', async () => removing.mock.callCount() === 1);
  await mkdir(join(dir, 'public'));
  await writeFile(join(dir, 'public', path), 'hello');
  await database.owner`UPDATE ub.deleted_files SET store = 'local/public' WHERE path = ${path}`;
  go();
  await waitFor('the first', async () => (await contents()).length === 1);
  await removeNow();
  await waitFor('the second', async () => (await contents()).length === 0);
});

test('a storage slow to remove a content holds no connection of the pool', async (t) => {
  await server.close();
  server = await startServer({ 'db.pool-size': '1' });
  const user = await signup();
  const { id } = await user.upload();
  let answer!: () => void;
  const slow = t.mock.method(server.storage!, 'delete', () => new Promise<void>((r) => (answer = r)));
  assert.equal((await user.call('DELETE', `/api/storage/files/${id}`)).status, 204);
  await waitFor('the removal', async () => slow.mock.callCount() === 1);
  try {
    const list = await fetch(url('/api/storage/files'), { headers: { Authorization: `Bearer ${user.token}` }, signal: AbortSignal.timeout(3000) });
    assert.deepEqual(await list.json(), { files: [], older: null });
  } finally {
    answer();
  }
  await waitFor('its row', async () => (await database.owner`SELECT 1 FROM ub.deleted_files`).length === 0);
});

test("another bucket in the configuration: what is to remove from the first stays noted, and it's said", async (t) => {
  const error = t.mock.method(console, 'error', () => undefined);
  const objects = new Set<string>();
  const s3 = createServer((req, res) => {
    if (req.method === 'PUT') objects.add(req.url!);
    if (req.method === 'DELETE') objects.delete(req.url!);
    req.resume().on('end', () => res.writeHead(req.method === 'DELETE' ? 204 : 200).end());
  }).listen(0, '127.0.0.1');
  await new Promise((r) => s3.once('listening', r));
  const endpoint = `http://127.0.0.1:${(s3.address() as AddressInfo).port}`;
  const withBucket = (bucket: string) =>
    startServer({
      'storage.type': 's3',
      'storage.s3.endpoint': endpoint,
      'storage.s3.region': 'auto',
      'storage.s3.bucket': bucket,
      'storage.s3.public-bucket': `${bucket}-public`,
      'storage.s3.access-key': 'a',
      'storage.s3.secret-key': 'b',
      'storage.s3.path-style': 'true',
    });
  try {
    await server.close();
    server = await withBucket('first');
    const user = await signup();
    const { path } = await user.upload(true);
    await server.close();
    await database.owner`DELETE FROM ub.users WHERE id = ${user.id}`;

    server = await withBucket('second');
    await waitFor('the log', async () => error.mock.callCount() > 0);
    assert.match(String(error.mock.calls[0]!.arguments[0]), new RegExp(`1 file\\(s\\) to remove .*${endpoint}/first-public`));
    assert.deepEqual([...objects], [`/first-public/${path}`]);
    await server.close();

    server = await withBucket('first');
    await waitFor('its content to go', async () => objects.size === 0);
  } finally {
    s3.close();
  }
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

test("a page of a user's files is read from their index, in its order: not all of them, then sorted", async () => {
  for (const at of [null, '2026-12-30T10:00:00Z']) {
    const plan = await database.owner.begin(async (sql) => {
      await sql`SET LOCAL enable_seqscan = off`;
      return sql.unsafe(`EXPLAIN ${MY_FILES}`, [randomUUID(), at, at && randomUUID()]);
    });
    const text = JSON.stringify(plan);
    assert.doesNotMatch(text, /Sort/, text);
    if (at) assert.match(text, /Index Cond: [^"]*ROW\(created_at, id\)/, text);
  }
});

test('a public file is found by its path without reading the whole table', async () => {
  const plan = await database.owner.begin(async (sql) => {
    await sql`SET LOCAL enable_seqscan = off`; // an empty table is read whole
    return sql`EXPLAIN SELECT id FROM ub.files WHERE path = 'a' AND public`;
  });
  assert.match(JSON.stringify(plan), /Index Cond/);
});
