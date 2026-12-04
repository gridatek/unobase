import { expect, test } from '@playwright/test';
import { anonymousClient, signup } from '../helpers';

const file = (content: string) => ({
  file: { name: 'hello.txt', mimeType: 'text/plain', buffer: Buffer.from(content) },
});

test('upload, list, download and delete a private file', async () => {
  const user = await signup();

  const upload = await user.api.post('/storage/files', { multipart: file('hello unobase') });
  expect(upload.status()).toBe(201);
  const stored = await upload.json();
  expect(stored.name).toBe('hello.txt');
  expect(stored.size).toBe(13);

  const list = await (await user.api.get('/storage/files')).json();
  expect(list.map((f: { id: string }) => f.id)).toEqual([stored.id]);

  const download = await user.api.get(`/storage/files/${stored.id}`);
  expect(download.status()).toBe(200);
  expect(await download.text()).toBe('hello unobase');

  expect((await user.api.delete(`/storage/files/${stored.id}`)).status()).toBe(204);
  expect((await user.api.get(`/storage/files/${stored.id}`)).status()).toBe(404);
});

test("users cannot see, download or delete another user's file", async () => {
  const alice = await signup();
  const bob = await signup();
  const stored = await (await alice.api.post('/storage/files', { multipart: file('secret') })).json();

  expect(await (await bob.api.get('/storage/files')).json()).toEqual([]);
  expect((await bob.api.get(`/storage/files/${stored.id}`)).status()).toBe(404);
  expect((await bob.api.delete(`/storage/files/${stored.id}`)).status()).toBe(404);

  // Still there for Alice.
  expect((await alice.api.get(`/storage/files/${stored.id}`)).status()).toBe(200);
});

test('storage requires login', async () => {
  const anon = await anonymousClient();
  expect((await anon.get('/storage/files')).status()).toBe(401);
  await anon.dispose();
});

test('an upload needs a non-empty file', async () => {
  const user = await signup();
  const missing = await user.api.post('/storage/files', { multipart: { other: 'no file field' } });
  expect(missing.status()).toBe(400);
  expect((await missing.json()).error).toBe('missing_file');

  const empty = await user.api.post('/storage/files', { multipart: file('') });
  expect(empty.status()).toBe(400);
  expect((await empty.json()).error).toBe('empty_file');
});

test('a file id must be a UUID', async () => {
  const user = await signup();
  const response = await user.api.get('/storage/files/not-a-uuid');
  expect(response.status()).toBe(400);
  expect((await response.json()).error).toBe('invalid_input');
});

test('an unknown path is a JSON 404 when logged in, 401 otherwise', async () => {
  const user = await signup();
  const response = await user.api.get('/storage/unknown');
  expect(response.status()).toBe(404);
  expect((await response.json()).error).toBe('not_found');

  const anon = await anonymousClient();
  expect((await anon.get('/storage/unknown')).status()).toBe(401);
  await anon.dispose();
});
