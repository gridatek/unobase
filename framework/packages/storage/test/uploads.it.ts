/**
 * Uploads in parts, which go on after a cut (docs/features/storage.md, "Large files"): the protocol of tus, by the client
 * of Unobase and by tus's own. On local disk, with PostgreSQL migrated by Flyway. Needs Docker. In parts on S3: s3.it.ts.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { createClient, UnobaseError } from '@unobase/client';
import { allFeatures, type Database, type RunningServer, start, startDatabase } from '@unobase/testing';
import { Upload } from 'tus-js-client';

import { storage } from '../src/index.ts';

const MB = 1024 * 1024;
const PART = 8 * MB;
const bytes = randomBytes(PART * 2 + 1234);
const film = new File([bytes], 'fête.mp4', { type: 'video/mp4' });
const sha = (content: Uint8Array) => createHash('sha256').update(content).digest('hex');

let database: Database;
let dir: string;
let server: RunningServer;
let token: string;

before(async () => {
  database = await startDatabase();
  dir = await mkdtemp(join(tmpdir(), 'unobase-uploads-'));
  const policy = storage({
    allowUnbucketed: true,
    buckets: {
      films: { public: true, temporary: true, maxFileSizeMb: 20, allowedTypes: ['video/*'] },
      staff: { role: 'admin' },
      photos: { public: true, image: { width: 64 } },
    },
  });
  server = await start({
    env: { ...database.env(), 'storage.local.path': dir, 'storage.max-file-size-mb': '30' },
    features: allFeatures().map((feature) => (feature.name === 'storage' ? policy : feature)),
  });
  token = await signup();
});

after(async () => {
  await server?.close();
  await database?.stop();
  if (dir) await rm(dir, { recursive: true, force: true });
});

const url = (path: string) => `http://localhost:${server.port}${path}`;

async function signup(): Promise<string> {
  const response = await fetch(url('/api/auth/sign-up/email'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${randomUUID()}@example.com`, password: 'correct horse battery', name: '' }),
  });
  return response.headers.get('set-auth-token')!;
}

/** The app's client, logged in, on a connection of the test's own. */
function app(connection: typeof fetch = fetch) {
  return createClient({
    backendUrl: `http://localhost:${server.port}`,
    token,
    fetch: connection,
  });
}

/** A request of the protocol, by hand. */
const tus = (method: string, path: string, headers: Record<string, string> = {}, body?: Uint8Array, as = token) =>
  fetch(url(path), {
    method,
    headers: { Authorization: `Bearer ${as}`, 'Tus-Resumable': '1.0.0', ...headers },
    ...(body && { body: new Uint8Array(body) }),
  });

const metadata = (values: Record<string, string>) =>
  Object.entries(values).map(([key, value]) => `${key} ${Buffer.from(value).toString('base64')}`).join(',');

const create = (size: number, values: Record<string, string> = { filename: 'a.bin' }, as?: string) =>
  tus('POST', '/api/storage/uploads', { 'Upload-Length': String(size), 'Upload-Metadata': metadata(values) }, undefined, as);

const patch = (path: string, offset: number, body: Uint8Array, as?: string) =>
  tus('PATCH', path, { 'Content-Type': 'application/offset+octet-stream', 'Upload-Offset': String(offset) }, body, as);

const error = async (response: Response) => [response.status, ((await response.json()) as { error: string }).error];

const offsetOf = async (path: string) => Number((await tus('HEAD', path)).headers.get('Upload-Offset'));

test('client.storage.upload: a large file goes in parts, and is the same as one sent whole', async () => {
  const progress: number[] = [];
  const file = await app().storage.upload(film, { onProgress: (sent, total) => progress.push(sent / total) });
  assert.deepEqual([file.name, file.size, file.contentType, file.public], ['fête.mp4', film.size, 'video/mp4', false]);
  assert.deepEqual(progress, [PART / film.size, (2 * PART) / film.size, 1]);
  assert.equal(sha(new Uint8Array(await (await app().storage.download(file.id)).arrayBuffer())), sha(bytes));
  assert.equal((await app().storage.list()).files[0]!.id, file.id);
  // A small one goes whole, and says it was sent too.
  const small: number[] = [];
  await app().storage.upload(new Blob(['hello']), { name: 'a.txt', onProgress: (sent) => small.push(sent) });
  assert.deepEqual(small, [5]);
});

test('client.storage.upload: after a cut it goes on where it was, whatever was lost', async () => {
  const sent: string[] = [];
  const cuts = new Set(['PATCH 1', 'PATCH 2', 'PATCH 4', 'GET 1']);
  const count: Record<string, number> = {};
  const connection: typeof fetch = async (input, init) => {
    const method = init!.method!;
    const cut = cuts.has(`${method} ${(count[method] = (count[method] ?? 0) + 1)}`);
    if (String(input).includes('/uploads')) sent.push(cut ? `${method} cut` : method);
    // The first is lost on its way, and the answers of the others: their parts have arrived.
    if (cut && count[method] === 1) throw new TypeError('Failed to fetch');
    const response = await fetch(input, init);
    if (!cut) return response;
    await response.arrayBuffer();
    throw new TypeError('Failed to fetch');
  };
  const file = await app(connection).storage.upload(film);
  assert.equal(sha(new Uint8Array(await (await app().storage.download(file.id)).arrayBuffer())), sha(bytes));
  assert.deepEqual(sent, [
    'POST', 'PATCH cut', 'HEAD', 'PATCH cut', 'HEAD', 'PATCH', 'PATCH cut', 'HEAD', 'GET cut', 'HEAD', 'GET',
  ]);
});

test('client.storage.upload: stopped by its signal, or refused, it leaves nothing', async () => {
  const stop = new AbortController();
  const upload = app().storage.upload(film, { signal: stop.signal, onProgress: () => stop.abort() });
  await assert.rejects(upload, { name: 'AbortError' });
  for (let i = 0; (await database.owner`SELECT 1 FROM ub.uploads WHERE NOT done`).length > 0; i++) {
    assert.ok(i < 100, 'still there');
    await sleep(50);
  }
  await assert.rejects(app().storage.upload(film, { bucket: 'staff' }), (e: UnobaseError) => e.status === 403);
  await assert.rejects(app().storage.upload(new Blob([new Uint8Array(31 * MB)])), (e: UnobaseError) => e.code === 'payload_too_large');
});

test('client.storage.upload: a large picture goes whole to a bucket that converts it', async () => {
  await assert.rejects(app().storage.upload(new File([bytes], 'a.png', { type: 'image/png' }), { bucket: 'photos' }), (e: UnobaseError) => {
    assert.deepEqual([e.status, e.message], [415, 'Expected a valid JPEG, PNG or WebP image']);
    return true;
  });
  assert.deepEqual(await error(await create(10, { filename: 'a.png', filetype: 'image/png', bucket: 'photos' })), [400, 'image_bucket']);
});

test("tus's own client, as it is by default: one request that keeps each part", async () => {
  const id = await new Promise<string>((resolve, reject) => {
    const upload = new Upload(Buffer.from(bytes), {
      endpoint: url('/api/storage/uploads'),
      headers: { Authorization: `Bearer ${token}` },
      metadata: { filename: 'film.mp4', filetype: 'video/mp4', bucket: 'films' },
      onError: reject,
      onSuccess: () => resolve(upload.url!.split('/').at(-1)!),
    });
    upload.start();
  });
  const file = (await (await tus('GET', `/api/storage/uploads/${id}`)).json()) as Record<string, unknown>;
  assert.deepEqual([file['id'], file['name'], file['bucket'], file['public'], file['size']], [id, 'film.mp4', 'films', true, film.size]);
  const content = await fetch(url(`/api/storage/public/${id}`));
  assert.equal(sha(new Uint8Array(await content.arrayBuffer())), sha(bytes));
  // As in the bucket's rules: temporary until it is claimed.
  const [row] = await database.owner`SELECT expires_at > now() AS temporary FROM ub.files WHERE id = ${id}`;
  assert.equal(row!['temporary'], true);
});

test('the protocol: created, continued, asked, ended', async () => {
  const created = await create(PART + 10);
  assert.equal(created.status, 201);
  const path = created.headers.get('Location')!;
  assert.match(path, /^\/api\/storage\/uploads\/[0-9a-f-]{36}$/);
  assert.equal(created.headers.get('Tus-Resumable'), '1.0.0');
  const day = Date.parse(created.headers.get('Upload-Expires')!) - Date.now();
  assert.ok(Math.abs(day - 24 * 3600 * 1000) < 60_000, String(day));

  const first = await patch(path, 0, bytes.subarray(0, PART));
  assert.deepEqual([first.status, first.headers.get('Upload-Offset')], [204, String(PART)]);
  const head = await tus('HEAD', path);
  assert.deepEqual(
    [head.status, head.headers.get('Upload-Offset'), head.headers.get('Upload-Length'), head.headers.get('Cache-Control')],
    [200, String(PART), String(PART + 10), 'no-store'],
  );
  assert.deepEqual(await error(await tus('GET', path)), [404, 'not_found'], 'not whole yet');
  assert.deepEqual(await error(await patch(path, 0, bytes.subarray(0, PART))), [409, 'conflict']);
  assert.equal(await offsetOf(path), PART);
  assert.deepEqual(await error(await patch(path, PART, bytes.subarray(0, 11))), [413, 'payload_too_large']);
  assert.equal((await patch(path, PART, bytes.subarray(PART, PART + 10))).status, 204);
  assert.equal(await offsetOf(path), PART + 10);
  const file = (await (await tus('GET', path)).json()) as { id: string; name: string; size: number };
  assert.deepEqual([path.endsWith(file.id), file.name, file.size], [true, 'a.bin', PART + 10]);
  // The file is another thing: its upload may be forgotten.
  assert.equal((await tus('DELETE', path)).status, 204);
  assert.equal((await tus('HEAD', path)).status, 404);
  assert.equal((await tus('HEAD', `/api/storage/files/${file.id}`)).status, 200);
});

test('the protocol: what is refused', async () => {
  const path = (await create(PART + 10)).headers.get('Location')!;
  const other = await signup();
  assert.equal((await tus('HEAD', path, {}, undefined, other)).status, 404);
  assert.deepEqual(await error(await patch(path, 0, bytes.subarray(0, PART), other)), [404, 'not_found']);
  assert.equal((await tus('DELETE', path, {}, undefined, other)).status, 404);
  assert.equal((await fetch(url(path), { method: 'HEAD' })).status, 401);
  // Parts too small to be kept: said, not taken for nothing again and again.
  assert.deepEqual(await error(await patch(path, 0, bytes.subarray(0, 100))), [400, 'invalid_part']);
  assert.deepEqual(await error(await tus('PATCH', path, { 'Upload-Offset': '0' }, bytes.subarray(0, 100))), [415, 'unsupported_type']);
  const old = await tus('POST', '/api/storage/uploads', { 'Tus-Resumable': '0.2.2', 'Upload-Length': '10' });
  assert.deepEqual([old.headers.get('Tus-Version'), ...(await error(old))], ['1.0.0', 412, 'unsupported_version']);
  assert.deepEqual(await error(await tus('POST', '/api/storage/uploads', { 'Upload-Defer-Length': '1' })), [400, 'invalid_input']);
  assert.deepEqual(await error(await create(0)), [400, 'empty_file']);
  assert.deepEqual(await error(await create(31 * MB)), [413, 'payload_too_large']);
  assert.deepEqual(await error(await create(21 * MB, { bucket: 'films', filetype: 'video/mp4' })), [413, 'payload_too_large']);
  assert.deepEqual(await error(await create(10, { bucket: 'films', filetype: 'text/plain' })), [415, 'unsupported_type']);
  assert.deepEqual(await error(await create(10, { bucket: 'staff' })), [403, 'forbidden']);
  assert.deepEqual(await error(await create(10, { bucket: 'none' })), [400, 'invalid_input']);
  assert.equal((await tus('DELETE', path)).status, 204);
});

test('a connection cut in the middle of a request: the parts that arrived are kept', async () => {
  const path = (await create(film.size)).headers.get('Location')!;
  await new Promise<void>((resolve) => {
    const sending = request(url(path), {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`, 'Tus-Resumable': '1.0.0', 'Content-Type': 'application/offset+octet-stream',
        'Upload-Offset': '0', 'Content-Length': film.size,
      },
    });
    sending.on('error', () => resolve());
    sending.write(bytes.subarray(0, PART + 5000), () => setTimeout(() => sending.destroy(new Error('cut')), 500));
  });
  for (let i = 0; (await offsetOf(path)) !== PART; i++) {
    assert.ok(i < 100, `at ${await offsetOf(path)}`);
    await sleep(50);
  }
  assert.equal((await patch(path, PART, bytes.subarray(PART))).status, 204);
  const id = path.split('/').at(-1)!;
  assert.equal(sha(new Uint8Array(await (await app().storage.download(id)).arrayBuffer())), sha(bytes));
});

test('a failed part leaves the offset unchanged and can be retried', async (t) => {
  const path = (await create(4)).headers.get('Location')!;
  const put = server.storage.putPart.bind(server.storage);
  t.mock.method(console, 'error', () => undefined);
  t.mock.method(server.storage, 'putPart', async (...args: Parameters<typeof put>) => {
    await put(...args);
    throw new Error('lost the storage response');
  }, { times: 1 });
  assert.equal((await patch(path, 0, Buffer.from('LOST'))).status, 500);
  assert.equal(await offsetOf(path), 0);
  assert.equal((await patch(path, 0, Buffer.from('KEPT'))).status, 204);
  assert.equal(await (await app().storage.download(path.split('/').at(-1)!)).text(), 'KEPT');
});

/** A backend with few connections. The uploads created with `begin` wait for `answers` in storage. */
async function slowStorage(t: TestContext, poolSize: number) {
  const small = await start({ env: { ...database.env(), 'storage.local.path': dir, 'db.pool-size': String(poolSize) } });
  const answers = Promise.withResolvers<void>();
  t.after(async () => {
    answers.resolve();
    await small.close();
  });
  const send = (method: string, path: string, headers: Record<string, string> = {}, body?: string, signal = AbortSignal.timeout(20_000)) =>
    fetch(`http://localhost:${small.port}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Tus-Resumable': '1.0.0', ...headers },
      signal,
      ...(body && { body }),
    });
  const quick = async (what: string) => {
    const start = Date.now();
    assert.equal((await send('GET', '/api/storage/files')).status, 200);
    assert.ok(Date.now() - start < 1500, `${what}: ${Date.now() - start} ms`);
  };
  const put = small.storage.putPart.bind(small.storage);
  const started: string[] = [];
  const slow = new Set<string>();
  const writing = Promise.withResolvers<void>();
  t.mock.method(small.storage, 'putPart', async (...args: Parameters<typeof put>) => {
    if (!slow.has(args[0])) return put(...args);
    started.push(args[0]);
    writing.resolve();
    await answers.promise;
    return put(...args);
  });
  const written = (path: string) => started.includes(path.split('/').at(-1)!);
  const begin = (count: number) =>
    Promise.all(Array.from({ length: count }, async () => {
      const path = (await send('POST', '/api/storage/uploads', { 'Upload-Length': '4' })).headers.get('Location')!;
      slow.add(path.split('/').at(-1)!);
      return path;
    }));
  const part = async (path: string, signal?: AbortSignal) =>
    (await send('PATCH', path, { 'Content-Type': 'application/offset+octet-stream', 'Upload-Offset': '0' }, 'FILM', signal)).status;
  const startFirst = async (path: string) => {
    const active = part(path);
    await Promise.race([writing.promise, active.then((status) => assert.fail(`first PATCH ended before reaching storage (${status})`))]);
    return { active };
  };
  return { send, quick, answers, written, begin, part, startFirst, port: small.port };
}

test('a slow storage: the rest of the backend goes on, and so do the uploads once it answers', async (t) => {
  const { send, quick, answers, written, begin, part } = await slowStorage(t, 4);
  const uploads = await begin(8);
  const parts = uploads.map((path) => part(path));
  await sleep(500);
  await quick('parts wait for the storage');

  // Their users cancel. One whose part is on its way: not yet, and the backend doesn't wait for it for long.
  const [busy, waiting] = [uploads.filter(written), uploads.filter((path) => !written(path))];
  assert.ok(busy.length > 0 && waiting.length > 1, `${busy.length} on their way, ${waiting.length} waiting`);
  const cancelled = [...busy, ...busy, waiting[0]!].map(async (path) => (await send('DELETE', path)).status);
  await sleep(500);
  await quick('cancelled uploads wait for their part');
  assert.deepEqual(await Promise.all(cancelled), [...busy, ...busy].map(() => 409).concat(204));

  answers.resolve();
  const kept = uploads.map((path) => (path === waiting[0] ? 409 : 204));
  assert.deepEqual(await Promise.all(parts), kept);
  assert.equal((await send('DELETE', busy[0]!)).status, 204);
});

test('a slow storage: few parts wait for it, not for long, and not those nobody wants any more', async (t) => {
  const { send, quick, answers, startFirst, begin, part } = await slowStorage(t, 2);
  const [first, last, next, disconnected, ...uploads] = await begin(19);
  const { active } = await startFirst(first!);
  const leaves = new AbortController();
  const parts = new Map(uploads.map((path) => [path, part(path)]));
  const left = assert.rejects(part(disconnected!, leaves.signal), { name: 'AbortError' });
  await sleep(500);
  // One is on its way, 16 wait: no more in memory.
  assert.equal(await part(last!), 503);
  // The same part again, on its way or waiting: refused at once.
  const [cancelled, waits] = uploads;
  const before = Date.now();
  assert.deepEqual([await part(first!), await part(waits!)], [409, 409]);
  // Cancelled, or its connection cut: it waits no more, and another has its place.
  assert.equal((await send('DELETE', cancelled!)).status, 204);
  assert.equal(await parts.get(cancelled!), 409);
  leaves.abort();
  await left;
  assert.ok(Date.now() - before < 2000, `${Date.now() - before} ms`);
  await sleep(200);
  // Both replacements must get a place. A full queue also gives 503, but immediately.
  const admitted = async (path: string) => {
    const start = performance.now();
    assert.equal(await part(path), 503);
    assert.ok(performance.now() - start >= 9000, 'the replacement was refused instead of waiting for its turn');
  };
  await Promise.all([admitted(last!), admitted(next!)]);
  assert.deepEqual(await Promise.all(uploads.slice(1).map((path) => parts.get(path))), uploads.slice(1).map(() => 503));
  await quick('nothing waits any more');
  answers.resolve();
  assert.equal(await active, 204);
  assert.equal(await part(waits!), 204);
});

test('a slow storage: an upload whose time ends meanwhile does not hold up the sweep', async (t) => {
  const { quick, answers, written, begin, part } = await slowStorage(t, 2);
  const [path] = await begin(1);
  await database.owner`UPDATE ub.uploads SET expires_at = now() + interval '1 second' WHERE id = ${path!.split('/').at(-1)!}`;
  const kept = part(path!);
  await sleep(1200);
  assert.ok(written(path!));
  await database.owner`SELECT pg_notify('unobase_deleted_files', '')`; // the sweep of each minute, now
  await sleep(300);
  await quick('the sweep meets the upload');
  answers.resolve();
  assert.equal(await kept, 204);
});

test('two requests with the same part: one counts, and its bytes are kept', async () => {
  const path = (await create(film.size)).headers.get('Location')!;
  const contents = [randomBytes(PART), randomBytes(PART)];
  const answers = await Promise.all(contents.map((content) => patch(path, 0, content)));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [204, 409]);
  assert.equal(await offsetOf(path), PART);
  const counts = contents[answers.findIndex(({ status }) => status === 204)]!;
  assert.equal(sha(await readFile(join(dir, path.split('/').at(-1)!))), sha(counts));
});

test('an upload left aside goes after a day, or with its account, and its content with it', async () => {
  const leaver = await signup();
  const waiting = async (as?: string) => {
    const path = (await create(film.size, undefined, as)).headers.get('Location')!;
    assert.equal((await patch(path, 0, bytes.subarray(0, PART), as)).status, 204);
    return path;
  };
  const [late, gone, left] = [await waiting(), await waiting(), await waiting(leaver)];
  const onDisk = async (path: string) => (await readdir(dir)).includes(path.split('/').at(-1)!);
  assert.deepEqual([await onDisk(late), await onDisk(gone), await onDisk(left)], [true, true, true]);

  await database.owner`UPDATE ub.uploads SET expires_at = now() WHERE id = ${late.split('/').at(-1)!}`;
  assert.equal((await tus('HEAD', late)).status, 404);
  assert.equal((await tus('DELETE', gone)).status, 204);
  await database.owner`DELETE FROM ub.users WHERE id = (SELECT owner_id FROM ub.uploads WHERE id = ${left.split('/').at(-1)!})`;
  // The sweep of each minute, now.
  await database.owner`SELECT pg_notify('unobase_deleted_files', '')`;
  for (let i = 0; (await onDisk(late)) || (await onDisk(gone)) || (await onDisk(left)); i++) {
    assert.ok(i < 100, 'still there');
    await sleep(50);
  }
  assert.equal((await database.owner`SELECT 1 FROM ub.uploads WHERE id = ${late.split('/').at(-1)!}`).length, 0);
});

// Start a streaming PATCH, but keep the last four bytes back until the first part is committed.
async function pausedPatch(port = server.port) {
  const path = (await create(PART + 4)).headers.get('Location')!;
  const id = path.split('/').at(-1)!;
  const sending = request(`http://localhost:${port}${path}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`, 'Tus-Resumable': '1.0.0', 'Content-Type': 'application/offset+octet-stream',
      'Upload-Offset': '0', 'Content-Length': PART + 4,
    },
  });
  const result = new Promise<number | undefined>((resolve, reject) => {
    sending.on('error', reject);
    sending.on('response', (res) => { res.resume(); resolve(res.statusCode); });
  });
  sending.write(bytes.subarray(0, PART));
  for (let i = 0; (await offsetOf(path)) !== PART; i++) {
    if (i > 100) { sending.destroy(); throw new Error('first part never committed'); }
    await sleep(50);
  }
  return { path, id, sending, result };
}

test('a PATCH cancelled between parts never queues its remaining bytes behind a slow write', async (t) => {
  const { port, begin, startFirst, send, answers } = await slowStorage(t, 2);
  const { path, sending, result } = await pausedPatch(port);
  try {
    const [other] = await begin(1);
    const { active } = await startFirst(other!);
    assert.equal((await send('DELETE', path)).status, 204);
    sending.end('LATE');
    assert.equal(await Promise.race([result, sleep(2000, 'still waiting')]), 409);
    answers.resolve();
    assert.equal(await active, 204);
  } finally { sending.destroy(); }
});

test('a late PATCH that gets 409 cannot overwrite the published file', async () => {
  const { path, id, sending, result } = await pausedPatch();
  const tail = async () => (await app().storage.download(id)).slice(-4).text();
  try {
    assert.equal((await patch(path, PART, Buffer.from('GOOD'))).status, 204);
    assert.equal(await tail(), 'GOOD');
    sending.end('LATE');
    assert.equal(await result, 409);
    assert.equal(await tail(), 'GOOD');
  } finally { sending.destroy(); }
});

test('a cancelled upload stays deleted when an in-flight PATCH continues', async () => {
  const { path, id, sending, result } = await pausedPatch();
  const onDisk = async () => (await readdir(dir)).includes(id);
  try {
    assert.equal(await onDisk(), true);
    assert.equal((await tus('DELETE', path)).status, 204);
    for (let i = 0; (await onDisk()) || (await database.owner`SELECT 1 FROM ub.deleted_files WHERE path = ${id}`).length; i++) {
      assert.ok(i < 100, 'did not clean up');
      await sleep(50);
    }
    sending.end('LATE');
    assert.ok([404, 409, 410].includes((await result)!));
    assert.equal((await database.owner`SELECT 1 FROM ub.uploads WHERE id = ${id}`).length, 0);
    for (let i = 0; await onDisk(); i++) {
      const queued = await database.owner`SELECT 1 FROM ub.deleted_files WHERE path = ${id}`;
      if (!queued.length) break;
      assert.ok(i < 100, 'late bytes never cleaned up');
      await sleep(50);
    }
    assert.equal(await onDisk(), false, 'orphaned content on disk');
  } finally { sending.destroy(); }
});

test('progress reaches the total after losing the final PATCH response', async () => {
  const progress: number[] = [];
  let dropped = false;
  const client = app(async (input, init) => {
    const response = await fetch(input, init);
    if (!dropped && init?.method === 'PATCH' && response.headers.get('Upload-Offset') === String(film.size)) {
      dropped = true;
      throw new TypeError('Lost response');
    }
    return response;
  });
  const file = await client.storage.upload(film, { onProgress: sent => progress.push(sent) });
  assert.equal(dropped, true);
  assert.equal(file.size, film.size);
  assert.deepEqual(progress, [PART, 2 * PART, film.size]);
});
