import { expect, test } from '@playwright/test';
import { anonymousClient, signup } from '../helpers';

/**
 * The demo's profile picture (docs/features/storage.md, "Example: a profile picture"): a public file, its id saved on the
 * profile by SQL (db/functions/R__2_090_profiles.sql), read by anyone without the backend.
 */
const picture = (isPublic: boolean) => ({
  multipart: {
    file: {
      name: 'me.png',
      mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWP4z8AAQVDqPwMDAEHSBfsYFwTiAAAAAElFTkSuQmCC', 'base64'),
    },
    ...(isPublic ? { bucket: 'avatars' } : {}),
  },
});

test('a profile picture: upload it as a public file, save it on the profile, anyone can read it', async () => {
  const user = await signup();
  // No picture yet.
  const profile = await (await user.api.post('/api/rpc/my_profile', { data: {} })).json();
  expect(profile.avatar_file_id).toBeNull();
  expect(profile.avatar_path).toBeNull();

  const file = await (await user.api.post('/api/storage/files', picture(true))).json();
  expect(file.public).toBe(true);
  expect(file.name).toBe('me.webp');
  const saved = await user.api.post('/api/rpc/set_avatar', {
    data: { file_id: file.id },
  });
  expect(saved.status()).toBe(200);
  expect(await saved.json()).toMatchObject({ avatar_file_id: file.id, avatar_path: file.path });
  const mine = await (await user.api.post('/api/rpc/my_profile', { data: {} })).json();
  expect(mine).toMatchObject({ avatar_file_id: file.id, avatar_path: file.path });

  // Anyone, without logging in, at the path: from the backend, and straight from the storage when it has a web
  // address.
  const anon = await anonymousClient();
  const read = await anon.get(`/api/storage/public/${mine.avatar_path}`);
  expect(read.status()).toBe(200);
  expect(read.headers()['content-type']).toBe('image/webp');
  expect((await read.body()).toString('ascii', 8, 12)).toBe('WEBP');
  const storageUrl = process.env['E2E_STORAGE_URL'];
  if (storageUrl) {
    const direct = await fetch(`${storageUrl}/${mine.avatar_path}`);
    expect(direct.status).toBe(200);
    expect(direct.headers.get('content-type')).toBe('image/webp');
    expect(Buffer.from(await direct.arrayBuffer())).toEqual(await read.body());
  }
  await anon.dispose();

  // Deleting the file removes the picture from the profile.
  expect((await user.api.delete(`/api/storage/files/${file.id}`)).status()).toBe(204);
  expect(await (await user.api.post('/api/rpc/my_profile', { data: {} })).json()).toMatchObject({
    avatar_file_id: null,
    avatar_path: null,
  });
  expect((await (await anonymousClient()).get(`/api/storage/public/${file.path}`)).status()).toBe(404);
});

test('the picture must be a public file of mine; null removes it; login required', async () => {
  const alice = await signup();
  const bob = await signup();
  const privateFile = await (await alice.api.post('/api/storage/files', picture(false))).json();
  const bobsFile = await (await bob.api.post('/api/storage/files', picture(true))).json();

  for (const fileId of [privateFile.id, bobsFile.id]) {
    const refused = await alice.api.post('/api/rpc/set_avatar', {
      data: { file_id: fileId },
    });
    expect(refused.status()).toBe(400);
    expect(await refused.json()).toEqual({
      error: 'function_error',
      message: 'Choose a new upload from your avatars bucket. It may have expired or already been used.',
    });
  }

  const mine = await (await alice.api.post('/api/storage/files', picture(true))).json();
  await alice.api.post('/api/rpc/set_avatar', { data: { file_id: mine.id } });
  const removed = await alice.api.post('/api/rpc/set_avatar', {
    data: { file_id: null },
  });
  expect(await removed.json()).toMatchObject({ avatar_file_id: null, avatar_path: null });
  // Bob's profile is his own.
  const bobs = await (await bob.api.post('/api/rpc/my_profile', { data: {} })).json();
  expect(bobs.avatar_file_id).toBeNull();
  expect(bobs.user_id).not.toBe((await removed.json()).user_id);

  const anon = await anonymousClient();
  expect((await anon.post('/api/rpc/set_avatar', { data: { file_id: mine.id } })).status()).toBe(401);
  expect((await anon.post('/api/rpc/my_profile', { data: {} })).status()).toBe(401);
  await anon.dispose();
});

test('simultaneous avatar changes keep only the winning upload', async () => {
  const { api } = await signup();
  const upload = async () => (await (await api.post('/api/storage/files', picture(true))).json()).id as string;
  const [a, b] = await Promise.all([upload(), upload()]);
  const set = (id: string) => api.post('/api/rpc/set_avatar', { data: { file_id: id } });
  for (const response of await Promise.all([set(a), set(b)])) expect(response.status()).toBe(200);
  const { avatar_file_id: winner } = await (await api.post('/api/rpc/my_profile', { data: {} })).json();
  expect([a, b]).toContain(winner);
  expect(await (await api.get('/api/storage/files')).json()).toEqual([expect.objectContaining({ id: winner })]);
  await api.post('/api/rpc/set_avatar', { data: {} });
  expect(await (await api.get('/api/storage/files')).json()).toEqual([]);
});
