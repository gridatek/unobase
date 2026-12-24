import { expect, test } from '@playwright/test';
import { createClient, UnobaseClient, UnobaseError } from '@unobase/client';
import { type DemoEndpoints, type DemoFunctions, type ProjectStats, values } from '../../../shared/types';
import { authClient, baseURL, loginWith, PASSWORD, signupWith } from '../helpers';

/**
 * The TypeScript client (framework/packages/client) against the real backend, in Node (token mode).
 * The browser tests (tests/ui) cover cookie mode, through the Angular app.
 */

function newClient(): UnobaseClient<DemoFunctions, DemoEndpoints> {
  return createClient<DemoFunctions, DemoEndpoints>({ backendUrl: baseURL(), values });
}

async function loggedIn(): Promise<UnobaseClient<DemoFunctions, DemoEndpoints>> {
  const client = newClient();
  await signupWith(client);
  return client;
}

test('defaults to token mode outside a browser', () => {
  expect(newClient().mode).toBe('token');
});

test('a session ended elsewhere: the next call is a 401, onLoggedOut fires, the token is dropped', async () => {
  const client = await loggedIn();
  let loggedOut = 0;
  client.onLoggedOut(() => loggedOut++);
  expect(await client.rpc('hello', {})).toBe('Hello, world!');

  // The same session, logged out from another device.
  const elsewhere = createClient({ backendUrl: baseURL(), token: client.token! });
  await authClient(elsewhere).signOut();

  const refused = await client.rpc('hello', {}).catch((e: unknown) => e);
  expect(refused).toBeInstanceOf(UnobaseError);
  expect((refused as UnobaseError).status).toBe(401);
  expect(loggedOut).toBe(1);
  expect(client.token).toBeNull();
  // Now a visitor: the public function answers.
  expect(await client.rpc('hello', {})).toBe('Hello, world!');
});

test("Better Auth's client on this client's session: signup, logout, login", async () => {
  const client = newClient();
  const auth = authClient(client);
  expect((await auth.getSession()).data).toBeNull();

  const email = await signupWith(client);
  expect(client.token).toBeTruthy();
  expect((await auth.getSession()).data!.user.email).toBe(email);
  expect(await client.rpc('list_my_projects', {})).toEqual([]);

  await auth.signOut();
  expect(client.token).toBeNull();
  expect((await auth.getSession()).data).toBeNull();

  await loginWith(client, email);
  expect((await auth.getSession()).data!.user.email).toBe(email);
});

test("the user's account: name, sessions, password, deletion (docs/auth/account.md)", async () => {
  const [client, other] = [newClient(), newClient()];
  const [auth, otherAuth] = [authClient(client), authClient(other)];
  const email = await signupWith(client);
  await auth.updateUser({ name: 'Ada Lovelace' });
  expect((await auth.getSession()).data!.user.name).toBe('Ada Lovelace');

  await loginWith(other, email);
  expect((await auth.listSessions()).data).toHaveLength(2);
  await auth.revokeOtherSessions();
  expect((await otherAuth.getSession()).data).toBeNull();

  const newPassword = 'another-horse-battery';
  expect((await auth.changePassword({ currentPassword: PASSWORD, newPassword })).error).toBeNull();
  expect((await auth.deleteUser({ password: PASSWORD })).error!.code).toBe('INVALID_PASSWORD');
  expect((await auth.deleteUser({ password: newPassword })).error).toBeNull();
  expect(client.token).toBeNull();
  expect((await auth.getSession()).data).toBeNull();
});

test('the ways to log in: the password (and Keycloak when it runs)', async () => {
  const config = await newClient().authConfig();
  expect(config).toMatchObject({ mode: 'default', password: true, passkeys: true, twoFactor: true });
  const providers = config.mode === 'default' ? config.providers : [];
  for (const provider of providers) expect(provider).toEqual({ id: 'oidc', name: 'Keycloak' });
});

test('a saved token can be reused by a new client', async () => {
  const first = newClient();
  const email = await signupWith(first);

  const second = createClient({ backendUrl: baseURL(), token: first.token! });
  expect((await authClient(second).getSession()).data!.user.email).toBe(email);
});

test('errors are thrown as UnobaseError with status and code', async () => {
  const refused = await newClient().rpc('create_project', { project_name: 'x' }).catch((e: unknown) => e);
  expect(refused).toBeInstanceOf(UnobaseError);
  expect((refused as UnobaseError).status).toBe(401);
  expect((refused as UnobaseError).code).toBe('unauthorized');
  expect((refused as UnobaseError).constraint).toBeUndefined();
});

test("a value a SQL constraint refuses: the error has the constraint's name", async () => {
  const client = await loggedIn();
  const refused = await client.rpc('create_project', { project_name: ' ' }).catch((e: unknown) => e);
  expect(refused).toBeInstanceOf(UnobaseError);
  expect(refused).toMatchObject({ status: 400, code: 'invalid_input', constraint: 'projects_name_check' });
});

test("rpc with another method (@method): GET's arguments in the query string, QUERY's in its body; 405 otherwise", async () => {
  const client = await loggedIn();
  const project = await client.rpc('create_project', { project_name: 'Read three ways' });
  // The project ids each way: a project's summary is filled by a job shortly after it's made (R__2_080_project_jobs.sql),
  // so the rows themselves may change between two calls.
  const ids = (projects: { id: string }[]) => projects.map((p) => p.id);
  const posted = ids(await client.rpc('list_my_projects', {}));
  expect(posted).toContain(project.id);
  // list_my_projects answers POST, GET and QUERY: the same projects each way.
  expect(ids(await client.rpc('list_my_projects', {}, { method: 'GET' }))).toEqual(posted);
  expect(ids(await client.rpc('list_my_projects', {}, { method: 'QUERY' }))).toEqual(posted);
  // A function that answers POST only: 405, which names its methods.
  const refused = await client.rpc('delete_project', { project_id: project.id }, { method: 'GET' }).catch((e: unknown) => e);
  expect(refused).toBeInstanceOf(UnobaseError);
  expect((refused as UnobaseError).status).toBe(405);
  expect((refused as UnobaseError).code).toBe('method_not_allowed');
});

test('rpc calls typed SQL functions', async () => {
  const client = await loggedIn();

  expect(await client.rpc('hello')).toBe('Hello, world!');
  expect(await client.rpc('hello', { name: 'Unobase' })).toBe('Hello, Unobase!');

  const created = await client.rpc('create_project', {
    project_name: 'From the client',
  });
  expect(created.name).toBe('From the client');

  const projects = await client.rpc('list_my_projects');
  expect(projects.map((p) => p.id)).toEqual([created.id]);

  expect(await client.rpc('delete_project', { project_id: created.id })).toBe(true);
  expect(await client.rpc('list_my_projects')).toEqual([]);

  // Compile-time checks: wrong names and arguments do not type-check.
  // @ts-expect-error unknown function
  await client.rpc('no_such_function').catch(() => undefined);
  // @ts-expect-error missing required argument
  await client.rpc('create_project').catch(() => undefined);
});

test('values as the types say (docs/database/types.md): dates are Temporal values, with the generated map and in the framework\'s results', async () => {
  const client = createClient<DemoFunctions, DemoEndpoints>({ backendUrl: baseURL(), values });
  await signupWith(client);
  const created = await client.rpc('create_project', { project_name: 'Dated' });
  expect(created.created_at).toBeInstanceOf(Temporal.Instant);
  const [listed] = await client.rpc('list_my_projects', {});
  expect(listed!.created_at.equals(created.created_at)).toBe(true);
  // The framework's own results, without the map: a file's createdAt.
  const stored = await client.storage.upload(new Blob(['dated'], { type: 'text/plain' }), 'dated.txt');
  expect(stored.createdAt).toBeInstanceOf(Temporal.Instant);
  // An untyped client has no map: a function's dates are the ISO strings JSON gives.
  const plain = createClient({ backendUrl: baseURL(), token: client.token! });
  const [raw] = (await plain.rpc('list_my_projects', {})) as { created_at: unknown }[];
  expect(typeof raw!.created_at).toBe('string');
});

test("the backend's URL: backendUrl, kept without its trailing slash", async () => {
  expect(createClient({ backendUrl: `${baseURL()}/` }).backendUrl).toBe(baseURL().replace(/\/+$/, ''));
  expect(await createClient({ backendUrl: `${baseURL()}/` }).rpc('hello', { name: 'slash' })).toBe('Hello, slash!');
});

test('untyped client calls any function by name', async () => {
  const client = createClient({ backendUrl: baseURL() });
  expect(await client.rpc('hello', { name: 'untyped' })).toBe('Hello, untyped!');

  const error = await client.rpc('no_such_function').catch((e: unknown) => e);
  expect((error as UnobaseError).status).toBe(404);
});

test('custom endpoints, typed by the backend spec (backend/openapi.yaml)', async () => {
  const client = await loggedIn();
  const one = await client.rpc('create_project', { project_name: 'one' });
  await client.rpc('create_project', { project_name: 'two' });

  // Typed: the result is ProjectStats, without a type argument.
  const stats: ProjectStats = await client.get('/custom/project-stats');
  expect(stats).toEqual({ projectCount: 2 });

  // A path parameter: any string in its place.
  const project = await client.get(`/custom/projects/${one.id}`);
  expect(project).toEqual({ id: one.id, name: 'one' });
  const other = await (await loggedIn()).get(`/custom/projects/${one.id}`).catch((e: unknown) => e);
  expect((other as UnobaseError).status).toBe(404);
  expect((other as UnobaseError).code).toBe('not_found');

  // Paths not in the map: untyped, as before (a path the frontend's proxy forwards, as the tests may go through it).
  const untyped = await client.get<{ user: { email: string } }>('/api/auth/get-session');
  expect(untyped.user.email).toBe((await authClient(client).getSession()).data!.user.email);
});

test('typed endpoint calls are checked by the compiler', () => {
  // Compile-time only (CI typecheck): never called.
  type Extra = DemoEndpoints & {
    'POST /custom/notes': {
      path: '/custom/notes';
      body: { text: string };
      returns: { id: string };
    };
  };
  const checks = async (client: UnobaseClient<DemoFunctions, Extra>) => {
    // @ts-expect-error projectCount is a number
    const wrong: string = (await client.get('/custom/project-stats')).projectCount;
    // @ts-expect-error the body must be { text: string }
    await client.post('/custom/notes', { text: 1 });
    // @ts-expect-error a body is required
    await client.post('/custom/notes');
    const created: { id: string } = await client.post('/custom/notes', {
      text: 'hi',
    });
    // An explicit type still works for any path.
    const free = await client.post<{ ok: boolean }>('/somewhere', {
      anything: true,
    });
    return [wrong, created, free];
  };
  expect(typeof checks).toBe('function');
});

test('storage: upload, list, download, delete', async () => {
  const client = await loggedIn();

  const stored = await client.storage.upload(new Blob(['hello client'], { type: 'text/plain' }), 'client.txt');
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
  const error = await client.storage.download(stored.id).catch((e: unknown) => e);
  expect((error as UnobaseError).status).toBe(404);
});

test('storage: a public file, read from its public URL without logging in', async () => {
  const client = await loggedIn();
  const picture = await client.storage.upload(new Blob(['a picture'], { type: 'image/png' }), {
    name: 'me.png',
    public: true,
  });
  expect(picture.public).toBe(true);
  expect(picture.path).toBe(picture.id);
  // No storageUrl given: from the backend.
  const url = client.storage.publicUrl(picture.path);
  expect(url).toBe(`${baseURL()}/storage/public/${picture.path}`);
  expect(await (await fetch(url)).text()).toBe('a picture');
  expect(
    createClient({
      storageUrl: 'https://files.example.com/',
    }).storage.publicUrl('x'),
  ).toBe('https://files.example.com/x');
  // A path in a folder keeps its slashes; each part is encoded.
  expect(createClient({ storageUrl: 'https://files.example.com' }).storage.publicUrl('avatars/my picture.png')).toBe(
    'https://files.example.com/avatars/my%20picture.png',
  );
  await client.storage.delete(picture.id);
});

test('storage: binary files keep their bytes; other users get 404', async () => {
  const alice = await loggedIn();
  const bob = await loggedIn();

  const bytes = new Uint8Array(64 * 1024).map((_, i) => i % 256);
  const stored = await alice.storage.upload(new File([bytes], 'data.bin', { type: 'application/octet-stream' }));
  expect(stored.name).toBe('data.bin');
  expect(stored.size).toBe(bytes.length);

  const downloaded = new Uint8Array(await (await alice.storage.download(stored.id)).arrayBuffer());
  expect(downloaded).toEqual(bytes);

  const error = await bob.storage.download(stored.id).catch((e: unknown) => e);
  expect((error as UnobaseError).status).toBe(404);

  await alice.storage.delete(stored.id);
});
