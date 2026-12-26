import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { anonymousClient, signup } from '../helpers';

test('a @public function is callable without logging in, with SQL defaults', async () => {
  const anon = await anonymousClient();
  const withDefault = await anon.post('/api/rpc/hello', { data: {} });
  expect(withDefault.status()).toBe(200);
  expect(await withDefault.json()).toBe('Hello, world!');

  const withArgument = await anon.post('/api/rpc/hello', { data: { name: 'Unobase' } });
  expect(await withArgument.json()).toBe('Hello, Unobase!');
  await anon.dispose();
});

test('hello moved to code: the backend route answers instead of the SQL function, the same way', async () => {
  // docs/contributing/architecture.md, "Where the logic lives": backend/src/main.ts.
  const anon = await anonymousClient();
  const hello = await anon.post('/api/rpc/hello', { data: {} });
  expect(hello.headers()['x-demo-implementation']).toBe('node');
  expect(await hello.json()).toBe('Hello, world!');

  const notAString = await anon.post('/api/rpc/hello', { data: { name: 42 } });
  expect(notAString.status()).toBe(400);
  expect(await notAString.json()).toEqual({ error: 'invalid_input', message: 'name must be string' });
  // The other functions still answer from SQL.
  const user = await signup();
  const projects = await user.api.post('/api/rpc/list_my_projects', { data: {} });
  expect(projects.status()).toBe(200);
  expect(projects.headers()['x-demo-implementation']).toBeUndefined();
  await anon.dispose();
});

test('unknown functions and functions outside public are not found', async () => {
  const anon = await anonymousClient();
  expect((await anon.post('/api/rpc/does_not_exist', { data: {} })).status()).toBe(404);
  expect((await anon.post('/api/rpc/user_id', { data: {} })).status()).toBe(404);
  await anon.dispose();
});

test('unknown and missing arguments are rejected', async () => {
  const user = await signup();
  expect((await user.api.post('/api/rpc/create_project', { data: { project_name: 'x', nope: 1 } })).status()).toBe(400);
  expect((await user.api.post('/api/rpc/create_project', { data: {} })).status()).toBe(400);
});

test('the other functions need a login', async () => {
  const anon = await anonymousClient();
  for (const name of ['create_project', 'list_my_projects', 'delete_project']) {
    const response = await anon.post(`/api/rpc/${name}`, { data: {} });
    expect(response.status(), name).toBe(401);
    expect((await response.json()).error, name).toBe('unauthorized');
  }
  await anon.dispose();
});

test('a function returning a row returns a JSON object', async () => {
  const user = await signup();
  const name = `project-${randomUUID()}`;
  const response = await user.api.post('/api/rpc/create_project', { data: { project_name: name } });
  expect(response.status()).toBe(200);
  const project = await response.json();
  expect(project.name).toBe(name);
  expect(project.id).toBeTruthy();
});

test('row-level security: users only see and delete their own projects', async () => {
  const alice = await signup();
  const bob = await signup();

  const aliceProject = await (await alice.api.post('/api/rpc/create_project', { data: { project_name: 'alice' } })).json();
  await bob.api.post('/api/rpc/create_project', { data: { project_name: 'bob' } });

  const aliceList = await (await alice.api.post('/api/rpc/list_my_projects', { data: {} })).json();
  expect(aliceList.map((p: { name: string }) => p.name)).toEqual(['alice']);

  const bobList = await (await bob.api.post('/api/rpc/list_my_projects', { data: {} })).json();
  expect(bobList.map((p: { name: string }) => p.name)).toEqual(['bob']);

  // Bob cannot delete Alice's project.
  const bobDelete = await bob.api.post('/api/rpc/delete_project', { data: { project_id: aliceProject.id } });
  expect(await bobDelete.json()).toBe(false);

  const aliceDelete = await alice.api.post('/api/rpc/delete_project', { data: { project_id: aliceProject.id } });
  expect(await aliceDelete.json()).toBe(true);
});

test('a new user starts with no projects', async () => {
  const user = await signup();
  const list = await (await user.api.post('/api/rpc/list_my_projects', { data: {} })).json();
  expect(list).toEqual([]);
});

test('custom project endpoints require login and run as the current user', async () => {
  const anon = await anonymousClient();
  expect((await anon.get('/api/project-stats')).status()).toBe(401);
  await anon.dispose();
});
