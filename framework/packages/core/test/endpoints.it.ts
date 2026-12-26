/**
 * The HTTP endpoints (auth, RPC, storage, access rules) on a real server, PostgreSQL migrated by Flyway with the demo
 * project's db/ folder. They mirror the Playwright API tests (projects/demo/e2e/tests/api), which will also run
 * against this backend once it is in Docker Compose (step 4 of docs/get-started/backend.md). Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { writeJson, writeValue } from '../../client/src/values.ts';
import * as errors from '../src/errors.ts';

const PASSWORD = 'correct-horse-battery';

let db: Database;
let server: RunningServer;
let base: string;
let storageDir: string;
/** A logged-in user, for the functions that need one: all but those with @public in their comment. */
let member: Client;

before(async () => {
  db = await startDatabase();
  storageDir = mkdtempSync(join(tmpdir(), 'unobase-storage-'));
  // A SQL function a project route replaces (docs/contributing/architecture.md, "Where the logic lives").
  await db.owner`CREATE FUNCTION fn.moved_to_code() RETURNS text LANGUAGE sql AS $$ SELECT 'from SQL' $$`;
  // A function returning one row, or none (a project id that doesn't exist).
  await db.owner`CREATE FUNCTION fn.project_or_none(project_id uuid) RETURNS public.projects LANGUAGE sql
    AS $$ SELECT * FROM public.projects WHERE id = project_id $$`;
  // Methods (docs/get-started/backend.md, "Endpoints"): @method in the comment; GET and QUERY only for reading functions.
  await db.owner.unsafe(`
    CREATE FUNCTION fn.method_get(n integer, tags text[] DEFAULT '{}') RETURNS jsonb STABLE LANGUAGE sql
      AS $$ SELECT jsonb_build_object('n', n, 'tags', tags) $$;
    COMMENT ON FUNCTION fn.method_get(integer, text[]) IS E'Reads.\\n@method get\\n@public';
    CREATE FUNCTION fn.method_query(filter jsonb) RETURNS jsonb STABLE LANGUAGE sql AS $$ SELECT filter $$;
    COMMENT ON FUNCTION fn.method_query(jsonb) IS E'@method query, post';
    CREATE FUNCTION fn.method_delete(id integer) RETURNS integer LANGUAGE sql AS $$ SELECT id $$;
    COMMENT ON FUNCTION fn.method_delete(integer) IS E'@method delete';
    CREATE FUNCTION fn.method_unsafe_get() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$;
    COMMENT ON FUNCTION fn.method_unsafe_get() IS E'@method get';
    CREATE TABLE public.sneaky_writes (n integer);
    CREATE FUNCTION fn.sneaky_write() RETURNS integer LANGUAGE sql SECURITY DEFINER
      AS $$ INSERT INTO public.sneaky_writes VALUES (1) RETURNING n $$;
    CREATE FUNCTION fn.sneaky_read() RETURNS integer STABLE LANGUAGE sql AS $$ SELECT fn.sneaky_write() $$;
    COMMENT ON FUNCTION fn.sneaky_read() IS E'@method get, query, post';
    CREATE FUNCTION fn.dated(day date, far date, span interval, at timestamptz) RETURNS jsonb STABLE LANGUAGE sql
      AS $$ SELECT jsonb_build_object('day', day = make_date(-44, 3, 15), 'far', far = make_date(10000, 1, 1),
        'span', span = interval '-1 hour -30 minutes', 'at', at = '0044-03-15 12:00:00+00 BC'::timestamptz) $$;
    COMMENT ON FUNCTION fn.dated(date, date, interval, timestamptz) IS E'@method get, post';
    CREATE FUNCTION fn."it's ""quoted"""("it's" text, "my""name" text DEFAULT 'none') RETURNS text[] LANGUAGE sql
      AS $$ SELECT ARRAY["it's", "my""name"] $$;
    CREATE FUNCTION fn.typed(tags text[] DEFAULT '{none}', counts integer[] DEFAULT '{}', meta jsonb DEFAULT '{}', day date DEFAULT NULL)
      RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('tags', tags, 'counts', counts, 'meta', meta, 'day', day) $$;
    CREATE FUNCTION fn.two_arguments(b text, a text) RETURNS text LANGUAGE sql AS $$ SELECT a || b $$;
    CREATE TABLE public.calls (n integer);
    CREATE FUNCTION fn.for_users() RETURNS text LANGUAGE sql SECURITY DEFINER
      AS $$ INSERT INTO public.calls VALUES (1); SELECT 'users only' $$;
    CREATE FUNCTION fn.for_everyone() RETURNS text LANGUAGE sql AS $$ SELECT 'everyone' $$;
    COMMENT ON FUNCTION fn.for_everyone() IS E'For visitors too.\\n@public';
    CREATE FUNCTION fn.about_public() RETURNS text LANGUAGE sql AS $$ SELECT 'users only' $$;
    COMMENT ON FUNCTION fn.about_public() IS E'Not @public: the hint is a line of its own.\\n@publicly\\n@public soon';
    CREATE FUNCTION fn.numbers() RETURNS SETOF integer LANGUAGE sql AS $$ SELECT generate_series(1, 3) $$;
    CREATE FUNCTION fn.pairs() RETURNS TABLE (n integer, label text) LANGUAGE sql AS $$ VALUES (1, 'a'), (2, NULL) $$;
    CREATE FUNCTION fn.nothing() RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;
    CREATE TABLE public.labels (name text NOT NULL CONSTRAINT labels_name_key UNIQUE CONSTRAINT labels_name_length CHECK (length(name) < 10));
    CREATE FUNCTION fn.add_label(name text) RETURNS void LANGUAGE sql SECURITY DEFINER
      AS $$ INSERT INTO public.labels VALUES (name) $$;
    CREATE TABLE public.label_uses (label text CONSTRAINT label_uses_label_fkey REFERENCES public.labels (name));
    CREATE FUNCTION fn.use_label(name text) RETURNS void LANGUAGE sql SECURITY DEFINER
      AS $$ INSERT INTO public.label_uses VALUES (name) $$;
    CREATE FUNCTION fn.fail(code text, named text DEFAULT '') RETURNS void LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'from SQL' USING ERRCODE = code, CONSTRAINT = named; END $$;
    CREATE FUNCTION fn.hang_up() RETURNS void LANGUAGE plpgsql SECURITY DEFINER
      AS $$ BEGIN PERFORM pg_terminate_backend(pg_backend_pid()); PERFORM pg_sleep(5); END $$;
    CREATE FUNCTION fn.buy() RETURNS void LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'Out of stock' USING ERRCODE = 'SH001', DETAIL = 'not sent'; END $$;
    CREATE TABLE public.bookings (hours int4range, CONSTRAINT bookings_overlap EXCLUDE USING gist (hours WITH &&));
    CREATE FUNCTION fn.book(starts integer, ends integer) RETURNS void LANGUAGE sql SECURITY DEFINER
      AS $$ INSERT INTO public.bookings VALUES (int4range(starts, ends)) $$;
    CREATE FUNCTION fn.find_label(name text) RETURNS text STABLE LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM public.labels l WHERE l.name = find_label.name) THEN
          RAISE EXCEPTION 'No label %', find_label.name USING ERRCODE = 'P0002';
        END IF;
        RETURN find_label.name;
      END $$;
    CREATE FUNCTION fn.strict_label(name text) RETURNS text STABLE LANGUAGE plpgsql SECURITY DEFINER AS $$
      DECLARE found_name text;
      BEGIN
        SELECT l.name INTO STRICT found_name FROM public.labels l WHERE l.name = strict_label.name;
        RETURN found_name;
      END $$;`);
  server = await start({
    env: { ...db.env(), 'storage.local.path': storageDir },
    publicRoutes: ['/api/rpc/moved_to_code', '/api/rpc/only_in_code'],
    configure: (app) => {
      // RPC functions in code: one replaces a SQL function, one has none.
      app.post('/api/rpc/moved_to_code', (c) => c.json('from code'));
      app.post('/api/rpc/broken_in_code', () => {
        throw new Error('connection lost');
      });
      app.post('/api/rpc/only_in_code', async (c) => c.json({ user: c.var.unobase.user?.id ?? null, body: await c.req.json() }));
      // A project route: requires login (not an open path) and runs as the current user.
      app.get('/custom/whoami', async (c) => {
        const [row] = await c.var.unobase.db.transaction((sql) => sql`SELECT current_setting('app.user_id') AS id`);
        return c.json({ id: row!.id });
      });
    },
  });
  base = `http://localhost:${server.port}`;
  member = (await signup()).api;
});

after(async () => {
  await server?.close();
  await db?.stop();
  if (storageDir) {
    rmSync(storageDir, { recursive: true, force: true });
  }
});

const uniqueEmail = () => `user-${randomUUID()}@example.com`;

/** A response whose JSON body is untyped, to keep the assertions short. */
type TestResponse = Omit<Response, 'json'> & { json(): Promise<any> };

/** A small HTTP client: Bearer token, or a cookie jar of one cookie. */
class Client {
  token: string | undefined;
  cookie: string | undefined;

  constructor(token?: string) {
    this.token = token;
  }

  async request(method: string, path: string, body?: unknown): Promise<TestResponse> {
    const headers: Record<string, string> = {};
    if (this.token) headers['Authorization'] = `Bearer ${this.token}`;
    if (this.cookie) headers['Cookie'] = this.cookie;
    let payload: string | FormData | undefined;
    if (body instanceof FormData) {
      payload = body;
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const response = await fetch(base + path, { method, headers, body: payload });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) this.cookie = setCookie.split(';')[0];
    return response as TestResponse;
  }

  get = (path: string) => this.request('GET', path);
  post = (path: string, body?: unknown) => this.request('POST', path, body);
  delete = (path: string) => this.request('DELETE', path);
}

async function signup(): Promise<{ id: string; email: string; token: string; api: Client }> {
  const email = uniqueEmail();
  const response = await new Client().post('/api/auth/sign-up/email', { email, password: PASSWORD, name: '' });
  assert.equal(response.status, 200);
  const { user } = (await response.json()) as { user: { id: string } };
  const token = response.headers.get('set-auth-token')!;
  return { id: user.id, email, token, api: new Client(token) };
}

describe('auth', () => {
  test('signing up: the user, a token and an HttpOnly session cookie, each enough by itself', async () => {
    const anon = new Client();
    const email = uniqueEmail();
    const response = await anon.post('/api/auth/sign-up/email', { email, password: PASSWORD, name: 'Ada' });
    assert.equal(response.status, 200);
    const { user } = await response.json();
    assert.equal(user.email, email);
    assert.match(user.id, /^[0-9a-f-]{36}$/);
    const cookie = response.headers.get('set-cookie')!;
    // Dev mode off (the default): HTTPS-only.
    for (const part of [/^unobase_session=/, /HttpOnly/, /SameSite=Lax/, /Path=\//, /Max-Age=2592000/, /Secure/]) {
      assert.match(cookie, part);
    }
    assert.deepEqual(await (await anon.get('/custom/whoami')).json(), { id: user.id });
    assert.deepEqual(await (await new Client(response.headers.get('set-auth-token')!).get('/custom/whoami')).json(), { id: user.id });
  });

  test('the password is a credential account (scrypt), the session in ub.sessions', async () => {
    const { email, token } = await signup();
    const [user] = await db.owner`SELECT id FROM ub.users WHERE email = ${email}`;
    const accounts = await db.owner`SELECT provider_id AS "providerId", password FROM ub.accounts WHERE user_id = ${user!.id}`;
    assert.deepEqual(
      accounts.map((a) => a.providerId),
      ['credential'],
    );
    assert.match(accounts[0]!.password, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
    const sessions = await db.owner`SELECT token FROM ub.sessions WHERE user_id = ${user!.id}`;
    assert.deepEqual(
      sessions.map((s) => s.token),
      [token.split('.')[0]],
    );
  });

  test('logging out clears the cookie', async () => {
    const logout = await (await signup()).api.post('/api/auth/sign-out');
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get('set-cookie')!, /^unobase_session=;.*Max-Age=0/);
  });

  test('requests without a session, or with an unknown cookie, are anonymous', async () => {
    const files = await new Client().get('/api/storage/files');
    assert.equal(files.status, 401);
    assert.deepEqual(await files.json(), { error: 'unauthorized', message: 'Not logged in' });
    assert.equal((await new Client().post('/api/rpc/hello', {})).status, 200);
    // A stale session cookie, which browsers keep sending: still anonymous.
    const stale = new Client();
    stale.cookie = 'unobase_session=not-a-real-token.signature';
    assert.equal((await stale.post('/api/rpc/hello', {})).status, 200);
    assert.equal((await stale.get('/api/storage/files')).status, 401);
  });

  test('a refused Bearer token is a 401, not an anonymous call; /api/auth/* still works with it', async () => {
    const refused = new Client('not-a-real-token');
    const hello = await refused.post('/api/rpc/hello', {});
    assert.equal(hello.status, 401);
    assert.equal((await hello.json()).error, 'unauthorized');
    // Logging in again, with the old token still sent.
    const again = await refused.post('/api/auth/sign-up/email', { email: uniqueEmail(), password: PASSWORD, name: '' });
    assert.equal(again.status, 200);

    // A token that worked, after logout: refused at once.
    const user = await signup();
    assert.equal((await user.api.post('/api/rpc/hello', {})).status, 200);
    assert.equal((await user.api.post('/api/auth/sign-out')).status, 200);
    assert.equal((await user.api.post('/api/rpc/hello', {})).status, 401);
  });
});

describe('rpc', () => {
  test('a function needs a login: 401 without one, before its arguments are read or any of its SQL runs', async () => {
    const calls = async () => (await db.owner`SELECT count(*)::int AS n FROM public.calls`)[0]!.n;
    const refused = await new Client().post('/api/rpc/for_users', {});
    assert.equal(refused.status, 401);
    assert.deepEqual(await refused.json(), { error: 'unauthorized', message: 'Not logged in' });
    assert.equal((await new Client().post('/api/rpc/for_users', '{not json')).status, 401);
    // Whatever the method: a visitor isn't told which ones it answers.
    assert.equal((await new Client().get('/api/rpc/for_users')).status, 401);
    // A stale session cookie, which browsers keep sending: nobody is logged in.
    const stale = new Client();
    stale.cookie = 'unobase_session=not-a-real-token.signature';
    assert.equal((await stale.post('/api/rpc/for_users', {})).status, 401);
    assert.equal(await calls(), 0);

    assert.equal(await (await member.post('/api/rpc/for_users', {})).json(), 'users only');
    assert.equal(await calls(), 1);
  });

  test('only the functions of fn are at /api/rpc: not public, ub nor another schema, even for a logged-in user', async () => {
    await db.owner.unsafe(`
      CREATE SCHEMA billing;
      CREATE FUNCTION public.in_public() RETURNS text LANGUAGE sql AS $$ SELECT 'public' $$;
      COMMENT ON FUNCTION public.in_public() IS '@public';
      CREATE FUNCTION billing.in_billing() RETURNS text LANGUAGE sql AS $$ SELECT 'billing' $$;
      CREATE FUNCTION ub.job_in_ub(payload jsonb) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;
      CREATE FUNCTION fn.in_fn() RETURNS text LANGUAGE sql AS $$ SELECT 'fn' $$;`);
    const own = await start({ env: db.env() });
    try {
      const call = (name: string) =>
        fetch(`http://localhost:${own.port}/api/rpc/${name}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${member.token}` },
          body: '{}',
        });
      assert.equal(await (await call('in_fn')).json(), 'fn');
      for (const name of ['in_public', 'in_billing', 'job_in_ub', 'user_id', 'realtime_authorize', 'public.in_public', 'ub.user_id']) {
        assert.equal((await call(name)).status, 404, name);
      }
    } finally {
      await own.close();
      await db.owner.unsafe('DROP SCHEMA billing CASCADE; DROP FUNCTION public.in_public(), ub.job_in_ub(jsonb), fn.in_fn()');
    }
  });

  test('@public in its comment, on a line of its own: visitors may call the function', async () => {
    assert.equal(await (await new Client().post('/api/rpc/for_everyone', {})).json(), 'everyone');
    assert.equal(await (await member.post('/api/rpc/for_everyone', {})).json(), 'everyone');
    assert.equal((await new Client().post('/api/rpc/about_public', {})).status, 401);
  });

  test('a project route on /api/rpc/<name> replaces the SQL function; in publicRoutes, visitors may call it', async () => {
    const moved = await new Client().post('/api/rpc/moved_to_code', {});
    assert.equal(moved.status, 200);
    assert.equal(await moved.json(), 'from code');

    assert.deepEqual(await (await new Client().post('/api/rpc/only_in_code', { a: 1 })).json(), {
      user: null,
      body: { a: 1 },
    });
    const user = await signup();
    const asUser = await (await user.api.post('/api/rpc/only_in_code', {})).json();
    assert.equal(typeof asUser.user, 'string');

    // The other functions still answer from SQL.
    assert.equal(await (await new Client().post('/api/rpc/hello', {})).json(), 'Hello, world!');
  });

  test('public functions are callable without logging in, with SQL defaults', async () => {
    const withDefault = await new Client().post('/api/rpc/hello', {});
    assert.equal(withDefault.status, 200);
    assert.match(withDefault.headers.get('content-type')!, /^application\/json/);
    assert.equal(await withDefault.json(), 'Hello, world!');

    assert.equal(await (await new Client().post('/api/rpc/hello', { name: 'Unobase' })).json(), 'Hello, Unobase!');
    assert.equal(await (await new Client().post('/api/rpc/hello')).json(), 'Hello, world!');
  });

  test('unknown functions and functions outside public are not found', async () => {
    const missing = await new Client().post('/api/rpc/does_not_exist', {});
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: 'not_found', message: 'Function not found: does_not_exist' });
    assert.equal((await new Client().post('/api/rpc/user_id', {})).status, 404);
  });

  test('unknown and missing arguments, and bodies that are not objects, are rejected', async () => {
    const user = await signup();
    const unknown = await user.api.post('/api/rpc/hello', { nope: 1 });
    assert.equal(unknown.status, 400);
    assert.deepEqual(await unknown.json(), { error: 'unknown_argument', message: 'Unknown argument(s): nope' });

    const missing = await user.api.post('/api/rpc/create_project', {});
    assert.deepEqual(await missing.json(), { error: 'missing_argument', message: 'Missing argument(s): project_name' });

    // Several: in order.
    const two = await user.api.post('/api/rpc/two_arguments', {});
    assert.deepEqual(await two.json(), { error: 'missing_argument', message: 'Missing argument(s): a, b' });
    const others = await user.api.post('/api/rpc/two_arguments', { z: 1, cc: 1, a: 'a' });
    assert.deepEqual(await others.json(), { error: 'unknown_argument', message: 'Unknown argument(s): cc, z' });

    const array = await user.api.post('/api/rpc/hello', [1]);
    assert.equal((await array.json()).error, 'invalid_body');

    const invalid = await user.api.post('/api/rpc/hello', '{not json');
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error, 'invalid_input');
  });

  test('names with quotes, for the function and its arguments', async () => {
    const path = `/api/rpc/${encodeURIComponent('it\'s "quoted"')}`;
    const all = await member.post(path, { "it's": "it's", 'my"name': '"x"' });
    assert.equal(all.status, 200);
    assert.deepEqual(await all.json(), ["it's", '"x"']);
    assert.deepEqual(await (await member.post(path, { "it's": 'x' })).json(), ['x', 'none']);
  });

  test('arguments by type: arrays, JSON, a date; a default when not given, not when null', async () => {
    const typed = async (args: object) => (await member.post('/api/rpc/typed', args)).json();
    const given = { tags: ['a,b', '"c"', "d'"], counts: [1, -2], meta: { a: [1, null, { b: "it's" }] }, day: '2026-12-19' };
    assert.deepEqual(await typed(given), given);
    assert.deepEqual(await typed({}), { tags: ['none'], counts: [], meta: {}, day: null });
    assert.deepEqual(await typed({ tags: [], meta: 'text' }), { tags: [], counts: [], meta: 'text', day: null });
  });

  test('results by type: a set is an array, of values or rows; void is a 204 without a body', async () => {
    const call = (name: string) => member.post(`/api/rpc/${name}`, {});
    assert.deepEqual(await (await call('numbers')).json(), [1, 2, 3]);
    assert.deepEqual(await (await call('pairs')).json(), [{ n: 1, label: 'a' }, { n: 2, label: null }]);
    const nothing = await call('nothing');
    assert.equal(nothing.status, 204);
    assert.equal(await nothing.text(), '');
  });

  test('a function returning no row returns null, not an object of nulls', async () => {
    const user = await signup();
    const none = await user.api.post('/api/rpc/project_or_none', { project_id: randomUUID() });
    assert.equal(none.status, 200);
    assert.equal(await none.text(), 'null');

    const created = await (await user.api.post('/api/rpc/create_project', { project_name: 'found' })).json();
    const found = await (await user.api.post('/api/rpc/project_or_none', { project_id: created.id })).json();
    assert.equal(found.name, 'found');
  });

  test('a function returning a row returns a JSON object', async () => {
    const user = await signup();
    const name = `project-${randomUUID()}`;
    const response = await user.api.post('/api/rpc/create_project', { project_name: name });
    assert.equal(response.status, 200);
    const project = await response.json();
    assert.equal(project.name, name);
    assert.ok(project.id);
  });

  test('row-level security: users only see and delete their own projects', async () => {
    const alice = await signup();
    const bob = await signup();

    const aliceProject = await (await alice.api.post('/api/rpc/create_project', { project_name: 'alice' })).json();
    await bob.api.post('/api/rpc/create_project', { project_name: 'bob' });

    const aliceList = await (await alice.api.post('/api/rpc/list_my_projects', {})).json();
    assert.deepEqual(
      aliceList.map((p: { name: string }) => p.name),
      ['alice'],
    );
    const bobList = await (await bob.api.post('/api/rpc/list_my_projects', {})).json();
    assert.deepEqual(
      bobList.map((p: { name: string }) => p.name),
      ['bob'],
    );

    assert.equal(await (await bob.api.post('/api/rpc/delete_project', { project_id: aliceProject.id })).json(), false);
    assert.equal(await (await alice.api.post('/api/rpc/delete_project', { project_id: aliceProject.id })).json(), true);
  });

  test('a new user starts with no projects (empty set is [])', async () => {
    const user = await signup();
    assert.deepEqual(await (await user.api.post('/api/rpc/list_my_projects', {})).json(), []);
  });

  test('methods: @method in the comment; GET from the query string, the others from a JSON body; 405 otherwise', async () => {
    const call = (method: string, path: string, body?: unknown) =>
      fetch(`${base}${path}`, {
        method,
        headers: { Authorization: `Bearer ${member.token}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    // GET: the query string, an array as a repeated parameter; HEAD as GET, without the body.
    const got = await call('GET', '/api/rpc/method_get?n=2&tags=a&tags=b');
    assert.equal(got.status, 200);
    assert.deepEqual(await got.json(), { n: 2, tags: ['a', 'b'] });
    const head = await call('HEAD', '/api/rpc/method_get?n=2');
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.deepEqual(await (await call('GET', '/api/rpc/method_get?n=1&nope=1')).json(), {
      error: 'unknown_argument',
      message: 'Unknown argument(s): nope',
    });
    // Not one of its methods: 405, with the ones it answers.
    const post = await call('POST', '/api/rpc/method_get', { n: 1 });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET, HEAD');
    assert.equal(((await post.json()) as { error: string }).error, 'method_not_allowed');
    // QUERY: a read with a JSON body; and POST, the second method listed.
    const queried = await call('QUERY', '/api/rpc/method_query', { filter: { status: 'open', tags: ['x'] } });
    assert.equal(queried.status, 200);
    assert.deepEqual(await queried.json(), { status: 'open', tags: ['x'] });
    assert.equal((await call('POST', '/api/rpc/method_query', { filter: {} })).status, 200);
    assert.equal((await call('GET', '/api/rpc/method_query')).headers.get('allow'), 'QUERY, POST');
    // DELETE, from its body.
    const deleted = await call('DELETE', '/api/rpc/method_delete', { id: 7 });
    assert.equal(deleted.status, 200);
    assert.equal(await deleted.json(), 7);
    // No hint: POST only.
    const hello = await call('GET', '/api/rpc/hello');
    assert.equal(hello.status, 405);
    assert.equal(hello.headers.get('allow'), 'POST');
    // @method get on a function that may change data: refused, so it answers no method at all.
    assert.equal((await call('GET', '/api/rpc/method_unsafe_get')).status, 404);
    assert.equal((await call('POST', '/api/rpc/method_unsafe_get', {})).status, 404);
  });

  test('GET and QUERY run read-only: a STABLE function that still writes (through a VOLATILE one) is refused', async () => {
    const call = (method: string) =>
      fetch(`${base}/api/rpc/sneaky_read`, {
        method,
        headers: { Authorization: `Bearer ${member.token}`, 'Content-Type': 'application/json' },
        body: method === 'GET' ? undefined : '{}',
      });
    const rows = async () => (await db.owner`SELECT count(*)::int AS n FROM public.sneaky_writes`)[0]!.n;
    // PostgreSQL doesn't stop a STABLE function from calling one that writes: the transaction does. The backend's log
    // names the function, for the builder: the client only sees the 405. Once: a crawler or a retrying client repeats
    // the request, not the warning.
    const warned: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void warned.push(args.join(' '));
    try {
      await call('GET');
      await call('GET');
      await call('QUERY');
    } finally {
      console.warn = warn;
    }
    const about = warned.filter((w) => /fn\.sneaky_read changes data/.test(w));
    assert.equal(about.length, 1, warned.join('\n'));
    assert.match(about[0]!, /fn\.sneaky_read changes data, so it can't answer GET: remove get and query from its @method/);
    for (const method of ['GET', 'QUERY']) {
      const refused = await call(method);
      assert.equal(refused.status, 405, method);
      assert.equal(refused.headers.get('allow'), 'POST', method);
      const body = (await refused.json()) as { error: string; message: string };
      assert.equal(body.error, 'method_not_allowed');
      assert.match(body.message, /sneaky_read changes data: GET and QUERY only read/);
      assert.equal(await rows(), 0, `${method}: nothing written`);
    }
    // POST may write.
    assert.equal((await call('POST')).status, 200);
    assert.equal(await rows(), 1);
  });

  test("GET's answers: private when a session asked (a shared cache keeps none), Vary on the session's headers; [] as ?tags=", async () => {
    const anonymous = await fetch(`${base}/api/rpc/method_get?n=1`);
    assert.equal(anonymous.status, 200);
    assert.equal(anonymous.headers.get('vary'), 'Cookie, Authorization');
    assert.equal(anonymous.headers.get('cache-control'), null);
    const user = await signup();
    const mine = await fetch(`${base}/api/rpc/method_get?n=1`, { headers: { Authorization: `Bearer ${user.token}` } });
    assert.equal(mine.status, 200);
    assert.equal(mine.headers.get('cache-control'), 'private');
    assert.equal(mine.headers.get('vary'), 'Cookie, Authorization');
    // An empty array: the name with no value.
    assert.deepEqual(await (await fetch(`${base}/api/rpc/method_get?n=1&tags=`)).json(), { n: 1, tags: [] });
  });

  test("the client's Temporal arguments, in a body or the query string: PostgreSQL reads them (BC years, negative intervals)", async () => {
    const args = {
      day: Temporal.PlainDate.from('-000043-03-15'),
      far: Temporal.PlainDate.from('+010000-01-01'),
      span: Temporal.Duration.from({ hours: -1, minutes: -30 }),
      at: Temporal.Instant.from('-000043-03-15T12:00:00Z'),
    };
    const all = { day: true, far: true, span: true, at: true };
    const headers = { Authorization: `Bearer ${member.token}`, 'Content-Type': 'application/json' };
    const post = await fetch(`${base}/api/rpc/dated`, { method: 'POST', headers, body: writeJson(args) });
    assert.deepEqual(await post.json(), all);
    const query = new URLSearchParams(Object.entries(args).map(([k, v]) => [k, String(writeValue(v))]));
    assert.deepEqual(await (await fetch(`${base}/api/rpc/dated?${query}`, { headers })).json(), all);
    // As JSON.stringify writes them (Temporal's ISO text), PostgreSQL refuses the BC year and the negative interval.
    for (const [name, value] of [['day', args.day], ['span', args.span]] as const) {
      const raw = await fetch(`${base}/api/rpc/dated`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...JSON.parse(writeJson(args)), [name]: value }),
      });
      assert.equal(raw.status, 400, `${name}: ${String(value)}`);
    }
  });

  test("a function's errors: 404 for no data found, 409 for a value already taken, 400 for another constraint", async () => {
    const call = async (name: string, value: string | null) => {
      const response = await member.post(`/api/rpc/${name}`, { name: value });
      return [response.status, response.status === 204 ? null : await response.json()];
    };
    assert.deepEqual(await call('find_label', 'red'), [404, { error: 'not_found', message: 'No label red' }]);
    // SELECT … INTO STRICT without a row raises the same P0002.
    assert.deepEqual(await call('strict_label', 'red'), [404, { error: 'not_found', message: 'query returned no rows' }]);
    assert.deepEqual(await call('add_label', 'red'), [204, null]);
    assert.deepEqual(await call('find_label', 'red'), [200, 'red']);
    assert.deepEqual(await call('add_label', 'red'), [
      409,
      {
        error: 'conflict',
        message: 'duplicate key value violates unique constraint "labels_name_key"',
        constraint: 'labels_name_key',
      },
    ]);
    // An exclusion constraint: an overlapping booking.
    const book = (starts: number, ends: number) => member.post('/api/rpc/book', { starts, ends });
    assert.equal((await book(9, 11)).status, 204);
    assert.equal((await book(11, 12)).status, 204);
    const overlap = await book(10, 12);
    assert.equal(overlap.status, 409);
    assert.deepEqual(await overlap.json(), {
      error: 'conflict',
      message: 'conflicting key value violates exclusion constraint "bookings_overlap"',
      constraint: 'bookings_overlap',
    });
    const [status, body] = await call('add_label', 'much too long');
    assert.equal(status, 400);
    assert.equal(body.error, 'invalid_input');
    assert.equal(body.constraint, 'labels_name_length');
    const unknown = await call('use_label', 'blue');
    assert.deepEqual([unknown[0], unknown[1].error, unknown[1].constraint], [400, 'invalid_input', 'label_uses_label_fkey']);
    // Not null: PostgreSQL names the column in the message, no constraint.
    const [nullStatus, nullBody] = await call('add_label', null);
    assert.equal(nullStatus, 400);
    assert.deepEqual(Object.keys(nullBody), ['error', 'message']);
  });

  test("errors by SQLSTATE: a client's with their message; PostgreSQL's own a 500, logged, the message only in dev mode", async () => {
    const dev = await start({
      env: { ...db.env(), 'storage.local.path': storageDir, UB_DEV_MODE: 'true' },
      configure: (app) => {
        app.post('/api/rpc/broken_in_code', () => {
          throw new Error('connection lost');
        });
      },
    });
    const log = console.error;
    let logged = 0;
    // A request's error only: the two backends' background work may log too.
    console.error = (...args: unknown[]) => {
      if (/^Unobase: POST \/api\/rpc\/\w+ failed: /.test(String(args[0]))) logged++;
      else log(...args);
    };
    /** Status, code, message and constraint, and whether the backend logged it. */
    const answer = async (name: string, args: object, port = server.port) => {
      const before = logged;
      const response = await fetch(`http://localhost:${port}/api/rpc/${name}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${member.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      });
      return { status: response.status, ...((await response.json()) as object), logged: logged > before };
    };
    try {
      const client: Record<string, [status: number, error: string]> = {
        42501: [403, 'forbidden'],
        P0001: [400, 'function_error'],
        P0002: [404, 'not_found'],
        23505: [409, 'conflict'],
        '23P01': [409, 'conflict'],
        23503: [400, 'invalid_input'],
        23514: [400, 'invalid_input'],
        '22P02': [400, 'invalid_input'],
        22023: [400, 'invalid_input'],
        // The project's own.
        SH001: [400, 'SH001'],
        SHOP1: [400, 'SHOP1'],
        99001: [400, '99001'],
      };
      for (const [code, [status, error]] of Object.entries(client)) {
        const expected = { status, error, message: 'from SQL', logged: false };
        assert.deepEqual(await answer('fail', { code }), expected, code);
        // The constraint's name, of a constraint's error only.
        const named = code.startsWith('23') ? { ...expected, constraint: 'labels_check' } : expected;
        assert.deepEqual(await answer('fail', { code, named: 'labels_check' }), named, code);
      }
      // The SQL's bugs (22012: a division by zero), a deadlock, a timeout, no more connections…; the last, a code PostgreSQL doesn't have today.
      for (const code of ['22012', 'P0003', 'P0004', '42P01', '40P01', '57014', '53300', '08006', '0A000', 'HV000', 'F0000', 'XX000', '42ZZZ']) {
        const hidden = { status: 500, error: 'internal_error', message: 'Internal error', logged: true };
        assert.deepEqual(await answer('fail', { code }), hidden, code);
        assert.deepEqual(await answer('fail', { code }, dev.port), { ...hidden, message: 'from SQL' }, `${code}, dev mode`);
      }
      // An error of the backend's code.
      const broken = { status: 500, error: 'internal_error', message: 'Internal error', logged: true };
      assert.deepEqual(await answer('broken_in_code', {}), broken);
      assert.deepEqual(await answer('broken_in_code', {}, dev.port), { ...broken, message: 'connection lost' });
      // The connection really lost, in the middle of a call; the next one works.
      const gone = "The database doesn't answer: try again in a moment";
      assert.deepEqual(await answer('hang_up', {}), { status: 503, error: 'unavailable', message: gone, logged: false });
      assert.equal(await (await new Client().post('/api/rpc/hello')).json(), 'Hello, world!');
    } finally {
      console.error = log;
      await dev.close();
    }
  });

  test("a function's own ERRCODE is the error's code, with its message", async () => {
    const response = await member.post('/api/rpc/buy');
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'SH001', message: 'Out of stock' });
  });

  test("PostgreSQL's classes of codes, which are no project's: those of its own list (errcodes.txt)", async () => {
    const [{ text }] = await db.owner`
      SELECT pg_read_file(setting || '/errcodes.txt') AS text FROM pg_config WHERE name = 'SHAREDIR'`;
    const codes = (text as string).match(/^[0-9A-Z]{5}(?=\s)/gm) ?? [];
    assert.ok(codes.length > 200, `${codes.length} codes read`);
    assert.deepEqual([...errors.POSTGRES_CLASSES].sort(), [...new Set(codes.map((code) => code.slice(0, 2)))].sort());
  });

  test('a bad value for a typed argument is invalid input', async () => {
    const user = await signup();
    const response = await user.api.post('/api/rpc/delete_project', { project_id: 'not-a-uuid' });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, 'invalid_input');
  });
});

describe('access rules', () => {
  test('project routes require login and run as the current user', async () => {
    assert.equal((await new Client().get('/custom/whoami')).status, 401);
    const user = await signup();
    assert.deepEqual(await (await user.api.get('/custom/whoami')).json(), { id: user.id });
  });

  test('unknown paths: 401 when anonymous, 404 when logged in', async () => {
    assert.equal((await new Client().get('/nothing-here')).status, 401);
    const user = await signup();
    const response = await user.api.get('/nothing-here');
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'not_found', message: 'Not found' });
  });

  test('open paths: login, @public SQL functions, health, public files; every other needs a login', async () => {
    const open: [method: string, path: string, status: number][] = [
      ['POST', '/api/auth/sign-up/email', 400],
      ['POST', '/api/auth/sign-in/email', 400],
      ['POST', '/api/auth/sign-out', 200],
      ['GET', '/api/auth/get-session', 200],
      ['POST', '/api/rpc/hello', 200],
      ['GET', '/api/health', 200],
      ['GET', '/api/storage/public/0b9f5c1e-1111-4222-8333-944455556666', 404],
    ];
    for (const [method, path, status] of open) {
      const response = await new Client().request(method, path, method === 'POST' ? {} : undefined);
      assert.equal(response.status, status, path);
    }
    for (const path of ['/api/storage/files', '/custom/x', '/', '/api/rpcx', '/api/health/db', '/rpc/hello']) {
      const response = await new Client().get(path);
      assert.equal(response.status, 401, path);
      assert.equal((await response.json()).error, 'unauthorized', path);
    }
  });
});

describe('cross-origin requests (docs/deploy/README.md)', () => {
  const APP = 'https://app.example.com';
  const OTHER = 'https://evil.example.com';
  let cors: RunningServer;

  before(async () => {
    cors = await start({
      env: { ...db.env(), 'storage.local.path': storageDir, 'cors-origins': APP },
    });
  });

  after(async () => {
    await cors?.close();
  });

  const request = (method: string, path: string, headers: Record<string, string>, port = cors.port) =>
    fetch(`http://localhost:${port}${path}`, { method, headers });
  const preflight = (origin: string, port?: number) =>
    request('OPTIONS', '/api/rpc/hello', { Origin: origin, 'Access-Control-Request-Method': 'POST' }, port);

  test('an allowed origin: the headers on answers and errors', async () => {
    for (const [method, path, status] of [['POST', '/api/rpc/hello', 200], ['GET', '/api/storage/files', 401], ['GET', '/api/auth/get-session', 200]] as const) {
      const response = await request(method, path, { Origin: APP });
      assert.equal(response.status, status);
      assert.equal(response.headers.get('access-control-allow-origin'), APP, path);
      assert.equal(response.headers.get('access-control-allow-credentials'), 'true', path);
      assert.match(response.headers.get('vary') ?? '', /Origin/, path);
    }
  });

  test('another origin, or none: the answer without the headers, but Vary', async () => {
    for (const headers of [{ Origin: OTHER }, {}] as Record<string, string>[]) {
      const response = await request('POST', '/api/rpc/hello', headers);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('access-control-allow-origin'), null);
      assert.equal(response.headers.get('access-control-allow-credentials'), null);
      assert.match(response.headers.get('vary') ?? '', /Origin/);
    }
  });

  test('the session cookie counts from the app\'s own origins only: another page is a visitor, even of a subdomain', async () => {
    const signedUp = await new Client().post('/api/auth/sign-up/email', { email: uniqueEmail(), password: PASSWORD, name: '' });
    const token = signedUp.headers.get('set-auth-token')!;
    const Cookie = signedUp.headers.getSetCookie()[0]!.split(';')[0]!;
    const projects = async () => (await (await new Client(token).post('/api/rpc/list_my_projects', {})).json()).length;
    /** A page's POST, as a browser sends it: without a preflight, as a form's. */
    const create = async (headers: Record<string, string>, port = cors.port) => {
      const response = await fetch(`http://localhost:${port}/api/rpc/create_project`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', Cookie, ...headers },
        body: '{"project_name":"from a page"}',
      });
      return response.status;
    };
    for (const origin of [OTHER, 'null', `https://localhost.example.com:${cors.port}`, 'http://localhost:1']) {
      assert.equal(await create({ Origin: origin }), 401, origin);
      assert.equal(await create({ Origin: origin }, server.port), 401, origin);
    }
    assert.equal(await projects(), 0);
    // Its own address, the allowed ones, and no page at all.
    assert.equal(await create({ Origin: `http://localhost:${cors.port}` }), 200);
    assert.equal(await create({ Origin: APP }), 200);
    assert.equal(await create({}), 200);
    // frontend.url, whose host forwards /api under another Host.
    assert.equal(await create({ Origin: server.config.appUrl }, server.port), 200);
    assert.equal(await projects(), 4);
    // A token is chosen by who sends it, wherever the page is from.
    assert.equal(await create({ Origin: OTHER, Cookie: '', Authorization: `Bearer ${token}` }), 200);
    // The project's routes and the files too; what is open to visitors stays open.
    const get = async (path: string) => (await request('GET', path, { Cookie, Origin: OTHER }, server.port)).status;
    assert.deepEqual([await get('/custom/whoami'), await get('/api/storage/files'), await get('/api/health')], [401, 401, 200]);
    assert.equal((await request('POST', '/api/rpc/hello', { Cookie, Origin: OTHER })).status, 200);
  });

  test('preflight: 204 with methods and headers for an allowed origin, 403 otherwise', async () => {
    const ok = await preflight(APP);
    assert.equal(ok.status, 204);
    assert.equal(ok.headers.get('access-control-allow-origin'), APP);
    assert.equal(ok.headers.get('access-control-allow-methods'), 'GET, QUERY, POST, PUT, PATCH, DELETE');
    assert.equal(ok.headers.get('access-control-allow-headers'), 'Accept, Authorization, Content-Type, Last-Event-ID, X-Captcha-Response');
    assert.equal(ok.headers.get('access-control-max-age'), '3600');

    const refused = await preflight(OTHER);
    assert.equal(refused.status, 403);
    assert.equal(refused.headers.get('access-control-allow-origin'), null);
    assert.deepEqual(await refused.json(), { error: 'forbidden', message: 'Origin not allowed' });
  });

  test('no allowed origins (everything on one): no CORS at all', async () => {
    const response = await request('POST', '/api/rpc/hello', { Origin: APP }, server.port);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
    assert.doesNotMatch(response.headers.get('vary') ?? '', /Origin/);
    // Not a preflight's answer: OPTIONS is a method like another.
    const options = await preflight(APP, server.port);
    assert.equal(options.headers.get('access-control-allow-origin'), null);
    assert.notEqual(((await options.json()) as { message: string }).message, 'Origin not allowed');
  });
});

describe('storage (local disk)', () => {
  const file = (content: string, name = 'hello.txt', type = 'text/plain') => {
    const form = new FormData();
    form.append('file', new Blob([content], { type }), name);
    return form;
  };

  test('upload, list, download and delete a private file', async () => {
    const user = await signup();

    const upload = await user.api.post('/api/storage/files', file('hello unobase'));
    assert.equal(upload.status, 201);
    const stored = await upload.json();
    assert.equal(stored.name, 'hello.txt');
    assert.equal(stored.size, 13);
    assert.equal(stored.contentType, 'text/plain');
    // Where it is in the storage: its id (no folders yet).
    assert.equal(stored.path, stored.id);
    assert.equal(stored.public, false);
    assert.match(stored.createdAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?Z$/);

    const list = await (await user.api.get('/api/storage/files')).json();
    assert.deepEqual(list, [stored]);

    const download = await user.api.get(`/api/storage/files/${stored.id}`);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-type'), 'text/plain');
    assert.equal(download.headers.get('content-length'), '13');
    assert.equal(download.headers.get('content-disposition'), 'attachment; filename="hello.txt"');
    assert.equal(await download.text(), 'hello unobase');

    assert.equal((await user.api.delete(`/api/storage/files/${stored.id}`)).status, 204);
    assert.equal((await user.api.get(`/api/storage/files/${stored.id}`)).status, 404);
  });

  test('non-ASCII names are kept and sent with an RFC 5987 file name', async () => {
    const user = await signup();
    const stored = await (await user.api.post('/api/storage/files', file('x', 'résumé été.txt'))).json();
    assert.equal(stored.name, 'résumé été.txt');
    const download = await user.api.get(`/api/storage/files/${stored.id}`);
    assert.equal(
      download.headers.get('content-disposition'),
      `attachment; filename="r_sum_ _t_.txt"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%C3%A9t%C3%A9.txt`,
    );
  });

  test("users cannot see, download or delete another user's file", async () => {
    const alice = await signup();
    const bob = await signup();
    const stored = await (await alice.api.post('/api/storage/files', file('secret'))).json();

    assert.deepEqual(await (await bob.api.get('/api/storage/files')).json(), []);
    assert.equal((await bob.api.get(`/api/storage/files/${stored.id}`)).status, 404);
    assert.equal((await bob.api.delete(`/api/storage/files/${stored.id}`)).status, 404);
    assert.equal((await alice.api.get(`/api/storage/files/${stored.id}`)).status, 200);
  });

  test('storage requires login; empty and missing files are rejected; files over 10 MB too', async () => {
    assert.equal((await new Client().get('/api/storage/files')).status, 401);
    const user = await signup();
    const empty = await user.api.post('/api/storage/files', file(''));
    assert.equal(empty.status, 400);
    assert.equal((await empty.json()).error, 'empty_file');
    const missing = await user.api.post('/api/storage/files', new FormData());
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).error, 'missing_file');
    const big = await user.api.post('/api/storage/files', file('x'.repeat(10 * 1024 * 1024 + 1)));
    assert.equal(big.status, 413);
    assert.deepEqual(await big.json(), {
      error: 'payload_too_large',
      message: 'The file is too large (at most 10 MB)',
    });
  });

  test('a public file: stored apart, readable by anyone at /api/storage/public/<path>, sandboxed', async () => {
    const alice = await signup();
    const bob = await signup();
    const anon = new Client();
    const form = file('<svg xmlns="http://www.w3.org/2000/svg"/>', 'avatar.svg', 'image/svg+xml');
    form.append('public', 'true');
    const upload = await alice.api.post('/api/storage/files', form);
    assert.equal(upload.status, 201);
    const stored = await upload.json();
    assert.equal(stored.public, true);
    // In the public store (local storage: the public folder), not with the private files.
    assert.ok(existsSync(join(storageDir, 'public', stored.id)));
    assert.ok(!existsSync(join(storageDir, stored.id)));

    const read = await anon.get(`/api/storage/public/${stored.path}`);
    assert.equal(read.status, 200);
    assert.equal(read.headers.get('content-type'), 'image/svg+xml');
    assert.equal(read.headers.get('cache-control'), 'public, max-age=86400');
    assert.equal(read.headers.get('x-content-type-options'), 'nosniff');
    assert.match(read.headers.get('content-security-policy') ?? '', /sandbox/);
    assert.equal(read.headers.get('content-disposition'), null);
    assert.equal(await read.text(), '<svg xmlns="http://www.w3.org/2000/svg"/>');

    // Still one of Alice's files: listed, downloaded and deleted by her only.
    assert.deepEqual(await (await alice.api.get('/api/storage/files')).json(), [stored]);
    assert.equal((await alice.api.get(`/api/storage/files/${stored.id}`)).status, 200);
    assert.equal((await bob.api.get(`/api/storage/files/${stored.id}`)).status, 404);
    assert.equal((await bob.api.delete(`/api/storage/files/${stored.id}`)).status, 404);

    // A private file is not public; nor an unknown id.
    const secret = await (await alice.api.post('/api/storage/files', file('secret'))).json();
    assert.equal(secret.public, false);
    assert.equal((await anon.get(`/api/storage/public/${secret.id}`)).status, 404);
    assert.equal((await anon.get('/api/storage/public/not-a-uuid')).status, 404);

    assert.equal((await alice.api.delete(`/api/storage/files/${stored.id}`)).status, 204);
    assert.equal((await anon.get(`/api/storage/public/${stored.id}`)).status, 404);
    // Its content just after (storage/test/storage.it.ts).
    for (let i = 0; i < 200 && existsSync(join(storageDir, 'public', stored.id)); i++) await new Promise((r) => setTimeout(r, 25));
    assert.ok(!existsSync(join(storageDir, 'public', stored.id)));

    const bad = file('x');
    bad.append('public', 'yes');
    assert.equal((await (await alice.api.post('/api/storage/files', bad)).json()).error, 'invalid_input');
  });
});

describe('storage limits (storage.max-file-size-mb, storage.allowed-types)', () => {
  test('a smaller size limit and only some content types', async () => {
    const limited = await start({
      env: {
        ...db.env(),
        'storage.local.path': storageDir,
        'storage.max-file-size-mb': '1',
        'storage.allowed-types': 'image/*, application/pdf',
      },
    });
    try {
      const url = `http://localhost:${limited.port}`;
      const response = await fetch(`${url}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: uniqueEmail(), password: PASSWORD, name: '' }),
      });
      const token = response.headers.get('set-auth-token')!;
      const upload = (size: number, type: string) => {
        const form = new FormData();
        form.append('file', new Blob(['x'.repeat(size)], { type }), 'file');
        return fetch(`${url}/api/storage/files`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: form,
        });
      };
      assert.equal((await upload(10, 'image/png')).status, 201);
      assert.equal((await upload(10, 'image/svg+xml; charset=utf-8')).status, 201);
      assert.equal((await upload(10, 'application/pdf')).status, 201);
      assert.equal((await upload(1024 * 1024, 'image/png')).status, 201);

      const text = await upload(10, 'text/plain');
      assert.equal(text.status, 415);
      assert.deepEqual(await text.json(), {
        error: 'unsupported_type',
        message: 'Files of type text/plain are not accepted (accepted: image/*, application/pdf)',
      });
      const big = await upload(1024 * 1024 + 1, 'image/png');
      assert.equal(big.status, 413);
      assert.deepEqual(await big.json(), {
        error: 'payload_too_large',
        message: 'The file is too large (at most 1 MB)',
      });
    } finally {
      await limited.close();
    }
  });
});
