/**
 * S3FileStore against a real S3-compatible server (RustFS, the same image as Docker Compose). Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import { AwsClient } from 'aws4fetch';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';

import { start, startDatabase } from '@unobase/testing';
import { PART_SIZE, S3FileStore } from '../../storage/src/store.ts';

const ACCESS_KEY = 'test_access_key';
const SECRET_KEY = 'test_secret_key_123';

let rustfs: StartedTestContainer;
let endpoint: string;

before(async () => {
  rustfs = await new GenericContainer('rustfs/rustfs:1.1.0')
    .withEnvironment({ RUSTFS_ACCESS_KEY: ACCESS_KEY, RUSTFS_SECRET_KEY: SECRET_KEY })
    .withExposedPorts(9000)
    .withWaitStrategy(Wait.forHttp('/health', 9000).forStatusCode(200))
    .start();
  endpoint = `http://${rustfs.getHost()}:${rustfs.getMappedPort(9000)}`;
});

after(async () => {
  await rustfs?.stop();
});

const config = (bucket: string, createBucket: boolean) => ({
  endpoint,
  region: 'us-east-1',
  bucket,
  publicBucket: `${bucket}-public`,
  accessKey: ACCESS_KEY,
  secretKey: SECRET_KEY,
  pathStyle: true,
  createBucket,
});

const store = (bucket: string, createBucket: boolean) => new S3FileStore(config(bucket, createBucket));

test('put, get and delete, creating the bucket on first upload', async () => {
  const s3 = store(`unobase-${randomUUID().slice(0, 8)}`, true);
  const key = randomUUID();
  const content = new TextEncoder().encode('hello s3 ✓');

  await s3.put(key, content, 'text/plain');
  await s3.head(key);
  assert.equal(await new Response(await s3.get(key)).text(), 'hello s3 ✓');

  await s3.delete(key);
  await assert.rejects(s3.get(key), /S3 GET .* failed: 404/);
  await assert.rejects(s3.head(key), /S3 HEAD .* failed: 404/);
  // Deleting again is fine.
  await s3.delete(key);
});

test('in parts: whole once it ends, sent twice or not; an upload that is given up leaves nothing', async () => {
  const s3 = store(`unobase-${randomUUID().slice(0, 8)}`, true);
  const [key, other] = [randomUUID(), randomUUID()];
  const content = new Uint8Array(PART_SIZE + 1000).map((_, i) => (i * 31) % 251);
  const upload = await s3.begin(key, 'video/mp4');
  await s3.putPart(key, upload, PART_SIZE, content.subarray(PART_SIZE));
  await s3.putPart(key, upload, 0, new Uint8Array(PART_SIZE));
  await s3.putPart(key, upload, 0, content.subarray(0, PART_SIZE));
  await assert.rejects(s3.head(key), /failed: 404/);
  await s3.finish(key, upload);
  assert.deepEqual(new Uint8Array(await new Response(await s3.get(key)).arrayBuffer()), content);
  await s3.finish(key, upload); // the database didn't answer after the first: again
  // S3 refuses a part once the multipart upload has ended.
  await assert.rejects(s3.putPart(key, upload, 0, new Uint8Array(PART_SIZE)), /failed: 404/);
  assert.deepEqual(new Uint8Array(await new Response(await s3.get(key)).arrayBuffer()), content);
  await s3.delete(key, upload);
  await assert.rejects(s3.head(key), /failed: 404/);

  const left = await s3.begin(other, 'video/mp4');
  await s3.putPart(other, left, 0, content.subarray(0, PART_SIZE));
  await s3.delete(other, left);
  await assert.rejects(s3.putPart(other, left, PART_SIZE, content.subarray(PART_SIZE)), /failed: 404/);
  await assert.rejects(s3.finish(other, left), /failed: 404/);
  await s3.delete(other, left);
});

test('a concurrent PATCH cannot replace an accepted S3 part before the upload ends', async (t) => {
  const database = await startDatabase();
  t.after(() => database.stop());
  const bucket = `unobase-${randomUUID().slice(0, 8)}`;
  const server = await start({
    env: {
      ...database.env(),
      'db.pool-size': '2', // one part at a time: the second is refused, it doesn't wait for the first
      'storage.type': 's3',
      'storage.max-file-size-mb': '20',
      'storage.s3.endpoint': endpoint,
      'storage.s3.region': 'us-east-1',
      'storage.s3.bucket': bucket,
      'storage.s3.public-bucket': `${bucket}-public`,
      'storage.s3.access-key': ACCESS_KEY,
      'storage.s3.secret-key': SECRET_KEY,
      'storage.s3.path-style': 'true',
      'storage.s3.create-bucket': 'true',
    },
  });
  const base = `http://localhost:${server.port}`;
  try {
    const signup = await fetch(base + '/api/auth/sign-up/email', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `${randomUUID()}@example.com`, password: 'correct horse battery', name: '' }),
    });
    const headers = { Authorization: `Bearer ${signup.headers.get('set-auth-token')}`, 'Tus-Resumable': '1.0.0' };
    const created = await fetch(base + '/api/storage/uploads', {
      method: 'POST', headers: { ...headers, 'Upload-Length': String(PART_SIZE + 4) },
    });
    assert.equal(created.status, 201);
    const path = created.headers.get('Location')!;
    const patch = async (offset: number, body: Uint8Array<ArrayBuffer>) => {
      const response = await fetch(base + path, {
        method: 'PATCH', body, signal: AbortSignal.timeout(10_000),
        headers: { ...headers, 'Content-Type': 'application/offset+octet-stream', 'Upload-Offset': String(offset) },
      });
      await response.arrayBuffer();
      return response.status;
    };

    // Both requests start at zero. Pause the first after the offset check, before S3 sees its bytes.
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const put = server.storage.putPart.bind(server.storage);
    t.mock.method(server.storage, 'putPart', async (...args: Parameters<typeof put>) => {
      entered.resolve();
      await resume.promise;
      return put(...args);
    }, { times: 1 });
    const first = patch(0, Buffer.alloc(PART_SIZE, 1));
    await Promise.race([entered.promise, first.then(() => assert.fail('first part never reached S3'))]);
    const second = await patch(0, Buffer.alloc(PART_SIZE, 2)).finally(() => resume.resolve());
    const statuses = [await first, second];
    assert.deepEqual([...statuses].sort(), [204, 409]);
    assert.equal(await patch(PART_SIZE, Buffer.from('TAIL')), 204);
    const file = await fetch(`${base}/api/storage/files/${path.split('/').at(-1)}`, { headers });
    assert.equal(file.status, 200);
    const data = Buffer.from(await file.arrayBuffer());
    assert.equal(data.subarray(PART_SIZE).toString(), 'TAIL');
    const accepted = statuses[0] === 204 ? 1 : 2;
    assert.ok(data.subarray(0, PART_SIZE).equals(Buffer.alloc(PART_SIZE, accepted)), 'the rejected PATCH changed the file');
  } finally {
    await server.close();
  }
});

test('binary content round-trips byte for byte', async () => {
  const s3 = store(`unobase-${randomUUID().slice(0, 8)}`, true);
  const key = randomUUID();
  const content = new Uint8Array(256 * 1024).map((_, i) => (i * 31) % 256);
  // As bytes, then as an upload's file.
  for (const body of [content, new File([content], 'a.bin')]) {
    await s3.put(key, body, 'application/octet-stream');
    const back = new Uint8Array(await new Response(await s3.get(key)).arrayBuffer());
    assert.deepEqual(back, content);
    await s3.delete(key);
  }
});

test('a part of an object: only its bytes', async () => {
  const s3 = store(`unobase-${randomUUID().slice(0, 8)}`, true);
  const key = randomUUID();
  await s3.put(key, new TextEncoder().encode('0123456789'), 'text/plain');
  const part = async (start: number, end: number) => new Response(await s3.get(key, { start, end })).text();
  assert.deepEqual([await part(0, 1), await part(4, 9), await part(9, 9)], ['01', '456789', '9']);
  await s3.delete(key);
  await assert.rejects(s3.get(key, { start: 0, end: 1 }), /S3 GET .* failed: 404/);
});

test('without createBucket, a missing bucket is an error', async () => {
  const s3 = store(`missing-${randomUUID().slice(0, 8)}`, false);
  await assert.rejects(s3.put(randomUUID(), new Uint8Array([1]), 'application/octet-stream'), /S3 PUT .* failed: 404/);
});

test('the public bucket: anyone can read its files, without signing; the private one: no one', async () => {
  const bucket = `unobase-${randomUUID().slice(0, 8)}`;
  const privateStore = store(bucket, true);
  const publicStore = new S3FileStore(config(bucket, true), { bucket: `${bucket}-public`, publicRead: true });
  const key = randomUUID();
  await publicStore.put(key, new TextEncoder().encode('<svg/>'), 'image/svg+xml');
  await privateStore.put(key, new TextEncoder().encode('secret'), 'text/plain');

  // What a browser does with <img src="…">: a plain GET.
  const read = await fetch(`${endpoint}/${bucket}-public/${key}`);
  assert.equal(read.status, 200);
  assert.equal(read.headers.get('content-type'), 'image/svg+xml');
  assert.equal(await read.text(), '<svg/>');
  assert.equal((await fetch(`${endpoint}/${bucket}/${key}`)).status, 403);
  // Reading, not listing or writing.
  assert.equal((await fetch(`${endpoint}/${bucket}-public`)).status, 403);
  assert.equal((await fetch(`${endpoint}/${bucket}-public/${randomUUID()}`, { method: 'PUT', body: 'x' })).status, 403);
});

test("a public bucket made without its policy: it gets it at the next upload; one that has a policy keeps it", async () => {
  const bucket = `unobase-${randomUUID().slice(0, 8)}`;
  const publicStore = () => new S3FileStore(config(bucket, true), { bucket, publicRead: true });
  const key = randomUUID();
  const read = async () => (await fetch(`${endpoint}/${bucket}/${key}`)).status;
  await store(bucket, true).put(key, new Uint8Array([1]), 'image/png'); // made, and nothing said of who reads it
  assert.equal(await read(), 403);
  await publicStore().put(key, new Uint8Array([1]), 'image/png');
  assert.equal(await read(), 200);

  const aws = new AwsClient({ accessKeyId: ACCESS_KEY, secretAccessKey: SECRET_KEY, service: 's3', region: 'us-east-1' });
  const Statement = [{ Effect: 'Allow', Principal: { AWS: ['*'] }, Action: ['s3:GetObject'], Resource: [`arn:aws:s3:::${bucket}/logos/*`] }];
  const own = await aws.fetch(`${endpoint}/${bucket}?policy`, { method: 'PUT', body: JSON.stringify({ Version: '2012-10-17', Statement }) });
  assert.ok(own.ok, await own.text());
  await publicStore().put(key, new Uint8Array([1]), 'image/png');
  assert.equal(await read(), 403);
});

test('keys must be UUIDs', async () => {
  const s3 = store('any', false);
  await assert.rejects(s3.get('../etc/passwd'), /Invalid storage key/);
});
