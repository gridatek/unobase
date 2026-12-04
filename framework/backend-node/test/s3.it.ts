/**
 * S3FileStore against a real S3-compatible server (RustFS, the same image as Docker Compose). Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';

import { S3FileStore } from '../src/storage/store.ts';

const ACCESS_KEY = 'test_access_key';
const SECRET_KEY = 'test_secret_key_123';

let rustfs: StartedTestContainer;
let endpoint: string;

before(async () => {
  rustfs = await new GenericContainer('rustfs/rustfs:1.0.7')
    .withEnvironment({ RUSTFS_ACCESS_KEY: ACCESS_KEY, RUSTFS_SECRET_KEY: SECRET_KEY })
    .withExposedPorts(9000)
    .withWaitStrategy(Wait.forHttp('/health', 9000).forStatusCode(200))
    .start();
  endpoint = `http://${rustfs.getHost()}:${rustfs.getMappedPort(9000)}`;
});

after(async () => {
  await rustfs?.stop();
});

const store = (bucket: string, createBucket: boolean) =>
  new S3FileStore({
    endpoint,
    region: 'us-east-1',
    bucket,
    accessKey: ACCESS_KEY,
    secretKey: SECRET_KEY,
    pathStyle: true,
    createBucket,
  });

test('put, get and delete, creating the bucket on first upload', async () => {
  const s3 = store(`monobase-${randomUUID().slice(0, 8)}`, true);
  const key = randomUUID();
  const content = new TextEncoder().encode('hello s3 ✓');

  await s3.put(key, content, 'text/plain');
  assert.equal(await new Response(await s3.get(key)).text(), 'hello s3 ✓');

  await s3.delete(key);
  await assert.rejects(s3.get(key), /S3 GET .* failed: 404/);
  // Deleting again is fine.
  await s3.delete(key);
});

test('binary content round-trips byte for byte', async () => {
  const s3 = store(`monobase-${randomUUID().slice(0, 8)}`, true);
  const key = randomUUID();
  const content = new Uint8Array(256 * 1024).map((_, i) => (i * 31) % 256);
  await s3.put(key, content, 'application/octet-stream');
  const back = new Uint8Array(await new Response(await s3.get(key)).arrayBuffer());
  assert.deepEqual(back, content);
});

test('without createBucket, a missing bucket is an error', async () => {
  const s3 = store(`missing-${randomUUID().slice(0, 8)}`, false);
  await assert.rejects(s3.put(randomUUID(), new Uint8Array([1]), 'application/octet-stream'), /S3 PUT .* failed: 404/);
});

test('keys must be UUIDs', async () => {
  const s3 = store('any', false);
  await assert.rejects(s3.get('../etc/passwd'), /Invalid storage key/);
});
