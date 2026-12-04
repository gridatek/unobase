import { expect, test } from '@playwright/test';
import { createClient, MonobaseClient, MonobaseError } from '@monobase-dev/client';
import { baseURL, PASSWORD, uniqueEmail } from '../helpers';

/**
 * The TypeScript client (framework/client) against the real backend, in Node (token mode).
 * The browser tests (tests/ui) cover cookie mode, through the Angular app.
 */

interface Project {
  id: string;
  owner_id: string;
  name: string;
  created_at: string;
}

interface DemoFunctions {
  hello: { args: { name?: string }; returns: string };
  create_project: { args: { project_name: string }; returns: Project };
  list_my_projects: { args: {}; returns: Project[] };
  delete_project: { args: { project_id: string }; returns: boolean };
}

function newClient(): MonobaseClient<DemoFunctions> {
  return createClient<DemoFunctions>({ baseUrl: baseURL() });
}

async function loggedIn(): Promise<MonobaseClient<DemoFunctions>> {
  const client = newClient();
  await client.auth.signup(uniqueEmail(), PASSWORD);
  return client;
}

test('defaults to token mode outside a browser', () => {
  expect(newClient().mode).toBe('token');
});

test('signup, me, logout, login', async () => {
  const client = newClient();
  const email = uniqueEmail();

  expect(await client.auth.me()).toBeNull();

  const session = await client.auth.signup(email, PASSWORD);
  expect(session.user.email).toBe(email);
  expect(client.token).toBe(session.token);
  expect(await client.auth.me()).toEqual(session.user);

  await client.auth.logout();
  expect(client.token).toBeNull();
  expect(await client.auth.me()).toBeNull();

  const again = await client.auth.login(email, PASSWORD);
  expect(again.user.id).toBe(session.user.id);
  expect(await client.auth.me()).toEqual(session.user);
});

test('a saved token can be reused by a new client', async () => {
  const first = newClient();
  const { user, token } = await first.auth.signup(uniqueEmail(), PASSWORD);

  const second = createClient({ baseUrl: baseURL(), token });
  expect(await second.auth.me()).toEqual(user);
});

test('errors are thrown as MonobaseError with status and code', async () => {
  const client = newClient();
  const error = await client.auth
    .login(uniqueEmail(), PASSWORD)
    .catch((e: unknown) => e);
  expect(error).toBeInstanceOf(MonobaseError);
  expect((error as MonobaseError).status).toBe(401);

  const forbidden = await client
    .rpc('create_project', { project_name: 'x' })
    .catch((e: unknown) => e);
  expect(forbidden).toBeInstanceOf(MonobaseError);
  expect((forbidden as MonobaseError).status).toBe(403);
  expect((forbidden as MonobaseError).code).toBe('forbidden');
});

test('rpc calls typed SQL functions', async () => {
  const client = await loggedIn();

  expect(await client.rpc('hello')).toBe('Hello, world!');
  expect(await client.rpc('hello', { name: 'Monobase' })).toBe(
    'Hello, Monobase!',
  );

  const created = await client.rpc('create_project', {
    project_name: 'From the client',
  });
  expect(created.name).toBe('From the client');

  const projects = await client.rpc('list_my_projects');
  expect(projects.map((p) => p.id)).toEqual([created.id]);

  expect(await client.rpc('delete_project', { project_id: created.id })).toBe(
    true,
  );
  expect(await client.rpc('list_my_projects')).toEqual([]);

  // Compile-time checks: wrong names and arguments do not type-check.
  // @ts-expect-error unknown function
  await client.rpc('no_such_function').catch(() => undefined);
  // @ts-expect-error missing required argument
  await client.rpc('create_project').catch(() => undefined);
});

test('untyped client calls any function by name', async () => {
  const client = createClient({ baseUrl: baseURL() });
  expect(await client.rpc('hello', { name: 'untyped' })).toBe(
    'Hello, untyped!',
  );

  const error = await client.rpc('no_such_function').catch((e: unknown) => e);
  expect((error as MonobaseError).status).toBe(404);
});

test('custom endpoints', async () => {
  const client = await loggedIn();
  await client.rpc('create_project', { project_name: 'one' });
  await client.rpc('create_project', { project_name: 'two' });

  expect(
    await client.get<{ projectCount: number }>('/custom/project-stats'),
  ).toEqual({ projectCount: 2 });
});

test('storage: upload, list, download, delete', async () => {
  const client = await loggedIn();

  const stored = await client.storage.upload(
    new Blob(['hello client'], { type: 'text/plain' }),
    'client.txt',
  );
  expect(stored).toMatchObject({
    name: 'client.txt',
    size: 12,
    contentType: 'text/plain',
  });

  expect((await client.storage.list()).map((f) => f.id)).toEqual([stored.id]);

  const blob = await client.storage.download(stored.id);
  expect(await blob.text()).toBe('hello client');

  await client.storage.delete(stored.id);
  expect(await client.storage.list()).toEqual([]);
  const error = await client.storage
    .download(stored.id)
    .catch((e: unknown) => e);
  expect((error as MonobaseError).status).toBe(404);
});

test('storage: binary files keep their bytes; other users get 404', async () => {
  const alice = await loggedIn();
  const bob = await loggedIn();

  const bytes = new Uint8Array(64 * 1024).map((_, i) => i % 256);
  const stored = await alice.storage.upload(
    new File([bytes], 'data.bin', { type: 'application/octet-stream' }),
  );
  expect(stored.name).toBe('data.bin');
  expect(stored.size).toBe(bytes.length);

  const downloaded = new Uint8Array(
    await (await alice.storage.download(stored.id)).arrayBuffer(),
  );
  expect(downloaded).toEqual(bytes);

  const error = await bob.storage.download(stored.id).catch((e: unknown) => e);
  expect((error as MonobaseError).status).toBe(404);

  await alice.storage.delete(stored.id);
});
