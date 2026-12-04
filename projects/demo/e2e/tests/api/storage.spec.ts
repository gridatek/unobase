import { expect, test } from '@playwright/test';
import { anonymousClient, signup } from '../helpers';

const file = (content: string) => ({
  file: { name: 'hello.txt', mimeType: 'text/plain', buffer: Buffer.from(content) },
});

test('upload, list, download and delete a private file', async () => {
  const user = await signup();

  const upload = await user.api.post('/storage/files', { multipart: file('hello monobase') });
  expect(upload.status()).toBe(201);
  const stored = await upload.json();
  expect(stored.name).toBe('hello.txt');
  expect(stored.size).toBe(14);

  const list = await (await user.api.get('/storage/files')).json();
  expect(list.map((f: { id: string }) => f.id)).toEqual([stored.id]);

  const download = await user.api.get(`/storage/files/${stored.id}`);
  expect(download.status()).toBe(200);
  expect(await download.text()).toBe('hello monobase');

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
