import { expect, test } from '@playwright/test';
import { anonymousClient, signup } from '../helpers';

const file = (content: string) => ({
  file: { name: 'hello.txt', mimeType: 'text/plain', buffer: Buffer.from(content) },
});

test('upload, list, download and delete a private file', async () => {
  const user = await signup();

  const upload = await user.api.post('/api/storage/files', { multipart: file('hello unobase') });
  expect(upload.status()).toBe(201);
  const stored = await upload.json();
  expect(stored.name).toBe('hello.txt');
  expect(stored.size).toBe(13);

  const list = await (await user.api.get('/api/storage/files')).json();
  expect(list.files.map((f: { id: string }) => f.id)).toEqual([stored.id]);

  const download = await user.api.get(`/api/storage/files/${stored.id}`);
  expect(download.status()).toBe(200);
  expect(await download.text()).toBe('hello unobase');

  expect((await user.api.delete(`/api/storage/files/${stored.id}`)).status()).toBe(204);
  expect((await user.api.get(`/api/storage/files/${stored.id}`)).status()).toBe(404);
});

test("users cannot see, download or delete another user's file", async () => {
  const alice = await signup();
  const bob = await signup();
  const stored = await (await alice.api.post('/api/storage/files', { multipart: file('secret') })).json();

  expect(await (await bob.api.get('/api/storage/files')).json()).toEqual({ files: [], older: null });
  expect((await bob.api.get(`/api/storage/files/${stored.id}`)).status()).toBe(404);
  expect((await bob.api.delete(`/api/storage/files/${stored.id}`)).status()).toBe(404);

  // Still there for Alice.
  expect((await alice.api.get(`/api/storage/files/${stored.id}`)).status()).toBe(200);
});

test('a public file is readable by anyone; a private one is not public', async () => {
  const user = await signup();
  const anon = await anonymousClient();
  const stored = await (
    await user.api.post('/api/storage/files', {
      multipart: { file: { name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from('a logo') }, public: 'true' },
    })
  ).json();
  expect(stored.public).toBe(true);
  expect(stored.path).toBe(stored.id);
  const read = await anon.get(`/api/storage/public/${stored.path}`);
  expect(read.status()).toBe(200);
  expect(read.headers()['x-content-type-options']).toBe('nosniff');
  expect(await read.text()).toBe('a logo');

  const secret = await (await user.api.post('/api/storage/files', { multipart: file('secret') })).json();
  expect(secret.public).toBe(false);
  expect((await anon.get(`/api/storage/public/${secret.path}`)).status()).toBe(404);
  await anon.dispose();
});

test('a file over the size limit (10 MB by default) is refused with a JSON error', async () => {
  const user = await signup();
  const big = await user.api.post('/api/storage/files', {
    multipart: {
      file: { name: 'big.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(10 * 1024 * 1024 + 1) },
    },
  });
  expect(big.status()).toBe(413);
  expect(await big.json()).toEqual({ error: 'payload_too_large', message: 'The file is too large (at most 10 MB)' });
});

test('storage requires login', async () => {
  const anon = await anonymousClient();
  expect((await anon.get('/api/storage/files')).status()).toBe(401);
  await anon.dispose();
});

test('an upload needs a non-empty file', async () => {
  const user = await signup();
  const missing = await user.api.post('/api/storage/files', { multipart: { other: 'no file field' } });
  expect(missing.status()).toBe(400);
  expect((await missing.json()).error).toBe('missing_file');

  const empty = await user.api.post('/api/storage/files', { multipart: file('') });
  expect(empty.status()).toBe(400);
  expect((await empty.json()).error).toBe('empty_file');
});

test('a file id must be a UUID', async () => {
  const user = await signup();
  const response = await user.api.get('/api/storage/files/not-a-uuid');
  expect(response.status()).toBe(400);
  expect((await response.json()).error).toBe('invalid_input');
});

test('an unknown path is a JSON 404 when logged in, 401 otherwise', async () => {
  const user = await signup();
  const response = await user.api.get('/api/storage/unknown');
  expect(response.status()).toBe(404);
  expect((await response.json()).error).toBe('not_found');

  const anon = await anonymousClient();
  expect((await anon.get('/api/storage/unknown')).status()).toBe(401);
  await anon.dispose();
});
