/**
 * The example of docs/get-started/sql-to-node.md: the demo's create_project moved to code answers what the SQL function
 * answers, to the same calls. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { FunctionRegistry } from '@unobase/rpc';
import { type Database, type RunningServer, start, startDatabase, type StartOptions } from '@unobase/testing';
import { stringify } from 'yaml';

import { auth } from '../../auth/src/index.ts';
import { openapi } from '../../openapi/src/index.ts';
import { loadProjectSpec } from '../../openapi/src/project.ts';
import { fixedSpec, openApiDocument } from '../../openapi/src/routes.ts';
import { type ApiDocument, generateTypes } from '../../openapi/src/types.ts';
import { rpc } from '../../rpc/src/index.ts';
import { ApiError } from '../src/index.ts';

let db: Database;
let sqlSide: RunningServer;
let codeSide: RunningServer;
let token: string;
let folder: string;

/** Step 2 of the guide. */
const SPEC = `
paths:
  /api/rpc/create_project:
    post:
      tags: [functions]
      operationId: create_project
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              properties:
                project_name: { type: string }
              required: [project_name]
              additionalProperties: false
      responses:
        '200': { description: The project }
`;

before(async () => {
  db = await startDatabase();
  // A row or none, with two methods; an argument of a type of the project's.
  await db.owner.unsafe(`
    CREATE FUNCTION fn.find_project(wanted uuid) RETURNS public.projects STABLE LANGUAGE sql
      AS $$ SELECT * FROM public.projects WHERE id = wanted AND owner_id = ub.user_id() $$;
    COMMENT ON FUNCTION fn.find_project(uuid) IS E'One of my projects.\\n@nullable\\n@method get, post';
    CREATE TYPE public.order_line AS (product text, quantity integer);
    CREATE FUNCTION fn.place(lines public.order_line[]) RETURNS integer LANGUAGE sql AS $$ SELECT cardinality(lines) $$;
    CREATE TABLE public.only_in_code (id integer PRIMARY KEY, note text);`);
  sqlSide = await start({ env: db.env(), features: [auth(), rpc()] });
  folder = mkdtempSync(join(tmpdir(), 'unobase-moved-'));
  writeFileSync(join(folder, 'openapi.yaml'), SPEC);
  codeSide = await start({
    env: { ...db.env(), 'openapi.file': join(folder, 'openapi.yaml') },
    features: [auth(), rpc(), openapi()],
    configure: (app, { db }) => {
      app.post('/api/rpc/create_project', async (c) => {
        const { project_name } = await c.req.json<{ project_name: string }>();

        const [row] = await c.var.unobase.db.transaction(
          (sql) => sql`
            INSERT INTO public.projects (owner_id, name)
            VALUES (ub.user_id(), ${project_name.trim()})
            RETURNING to_json(projects) AS project`,
        );
        return c.json(row!.project);
      });
      // With its events, jobs and emails, in the same transaction.
      app.post('/api/rpc/announce', async (c) => {
        const { fail } = await c.req.json<{ fail: boolean }>();
        await c.var.unobase.db.transaction(async (sql) => {
          await sql`SELECT ub.enqueue_job('from_code', ${sql.json({ id: 1 })})`;
          await sql`SELECT ub.notify_user(ub.user_id(), 'from_code', ${sql.json({ id: 1 })})`;
          await sql`SELECT ub.send_email_to_user(ub.user_id(), 'From code', 'Hello')`;
          if (fail) throw new ApiError(409, 'sold_out', 'Nothing left');
        });
        return c.json(true);
      });
      // Every user's rows, for an admin: SECURITY DEFINER in SQL.
      app.post('/api/rpc/count_projects', async (c) => {
        c.var.unobase.requireRole('admin');
        const [row] = await db.asSystem((sql) => sql`SELECT count(*)::int AS projects FROM public.projects`);
        return c.json(row!.projects);
      });
    },
  });
  ({ token } = await enter(sqlSide, 'sign-up/email', { email: `moved-${randomUUID()}@example.com`, password: 'correct-horse-battery', name: '' }));
});

after(async () => {
  await sqlSide?.close();
  await codeSide?.close();
  await db?.stop();
  if (folder) rmSync(folder, { recursive: true, force: true });
});

async function call(server: RunningServer, path: string, body: unknown, auth?: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`http://localhost:${server.port}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

/** A login or a signup: the user, and their session's token. */
async function enter(server: RunningServer, path: string, body: object): Promise<{ id: string; token: string }> {
  const headers = { 'Content-Type': 'application/json' };
  const response = await fetch(`http://localhost:${server.port}/api/auth/${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const { user } = (await response.json()) as { user: { id: string } };
  return { id: user.id, token: response.headers.get('set-auth-token')! };
}

test('the moved function: the same project, the same errors', async () => {
  // The date's form, +00:00 included; PostgreSQL drops the last zeros of its microseconds.
  const shape = ({ status, body }: { status: number; body: any }) => ({
    status,
    body: body.id ? { ...body, id: 'uuid', created_at: body.created_at.replace(/\d/g, '0').replace(/\.0+/, '') } : body,
  });
  const both = async (args: object | string, auth?: string) => {
    const [fromSql, fromCode] = [await call(sqlSide, '/api/rpc/create_project', args, auth), await call(codeSide, '/api/rpc/create_project', args, auth)];
    assert.deepEqual(shape(fromCode), shape(fromSql));
    return fromCode;
  };
  assert.equal((await both({ project_name: ' Website ' }, token)).body.name, 'Website');
  // No login; a name the table refuses (its constraint).
  assert.equal((await both({ project_name: 'x' })).status, 401);
  assert.equal((await both({ project_name: ' ' }, token)).body.constraint, 'projects_name_check');
  // Its arguments, checked from openapi.yaml: the same answers.
  assert.equal((await both({}, token)).body.error, 'missing_argument');
  assert.equal((await both('', token)).body.error, 'missing_argument');
  assert.equal((await both({ project_name: 'x', nope: 1 }, token)).body.error, 'unknown_argument');
  assert.equal((await both([], token)).body.error, 'invalid_body');
  assert.equal((await both('{"project_name":', token)).body.error, 'invalid_input');
  // SQL would make a text of the number: the description says a text.
  const number = await call(codeSide, '/api/rpc/create_project', { project_name: 5 }, token);
  assert.deepEqual(number, { status: 400, body: { error: 'invalid_input', message: 'project_name must be string' } });
});

/** What the frontend's types say of a function (`unobase types`). */
async function typed(name: string, spec?: string): Promise<string | undefined> {
  const document = await openApiDocument(sqlSide.db, new FunctionRegistry(sqlSide.db, { checkIntervalMs: null }), spec, { allTypes: true });
  const endpoints = spec ? { endpoints: { name: 'Endpoints', spec: loadProjectSpec(spec, fixedSpec())! } } : {};
  const types = generateTypes(document as unknown as ApiDocument, { name: 'Functions', command: 'unobase types', ...endpoints });
  return types.split('\n').find((line) => line.startsWith(`  ${name}: {`));
}

/** The backend in dev mode with this openapi.yaml: what it serves at /api/openapi.json, and its own calls. */
async function dev<T>(spec: object | null, configure: StartOptions['configure'], work: (server: RunningServer, document: any) => Promise<T>): Promise<T> {
  const file = join(folder, `${randomUUID()}.yaml`);
  if (spec) writeFileSync(file, stringify(spec));
  const server = await start({
    env: { ...db.env(), UB_DEV_MODE: 'true', ...(spec ? { 'openapi.file': file } : {}) },
    features: [auth(), rpc(), openapi()],
    configure,
  });
  try {
    return await work(server, await (await fetch(`http://localhost:${server.port}/api/openapi.json`)).json());
  } finally {
    await server.close();
  }
}

test("step 2, the function's description copied from /api/openapi.json as it is: it starts, and the frontend's types don't change", async () => {
  const copied = await dev(null, undefined, async (_server, document) => document.paths as Record<string, Record<string, unknown>>);
  const names = ['create_project', 'find_project', 'place'];
  const inSql = await Promise.all(names.map((name) => typed(name)));
  assert.match(inSql[1]!, /returns: ProjectRow \| null; method: 'GET' \| 'POST' /);

  // Whole; or one of its methods, the other staying in SQL.
  for (const methods of [['get', 'post'], ['post'], ['get']]) {
    const paths = Object.fromEntries(names.map((name) => [`/api/rpc/${name}`, copied[`/api/rpc/${name}`]!]));
    paths['/api/rpc/find_project'] = Object.fromEntries(methods.map((method) => [method, paths['/api/rpc/find_project']![method]]));
    const file = join(folder, `copied-${methods.join('-')}.yaml`);
    writeFileSync(file, stringify({ paths }));
    assert.deepEqual(await Promise.all(names.map((name) => typed(name, file))), inSql, methods.join());

    const configure: StartOptions['configure'] = (app) => {
      app.on(methods.map((method) => method.toUpperCase()), '/api/rpc/find_project', (c) => c.json('code'));
      app.post('/api/rpc/create_project', (c) => c.json('code'));
      app.post('/api/rpc/place', async (c) => c.json((await c.req.json<{ lines: unknown[] }>()).lines.length));
    };
    await dev({ paths }, configure, async (server, document) => {
      const { get, post } = document.paths['/api/rpc/find_project'];
      assert.deepEqual([get.operationId, post.operationId], ['find_project', 'find_project.post'], methods.join());
      assert.ok(document.components.schemas['public.projects']);
      // The arguments of the database's types are checked before the code.
      assert.deepEqual(await call(server, '/api/rpc/place', { lines: [{ product: 'tea', quantity: 2 }] }, token), { status: 200, body: 1 });
      const wrong = await call(server, '/api/rpc/place', { lines: [{ product: 'tea', quantity: 'two' }] }, token);
      assert.deepEqual([wrong.status, wrong.body.error], [400, 'invalid_input']);
      assert.match(wrong.body.message, /lines\.0\.quantity/);
    });
  }
});

test("openapi.yaml may name any table of the database, by its SQL name: one that isn't there stops the startup", async () => {
  const answers = (name: string) => ({
    paths: {
      '/custom/notes': {
        get: { operationId: 'notes', responses: { '200': { description: 'ok', content: { 'application/json': { schema: { type: 'array', items: { $ref: `#/components/schemas/${name}` } } } } } } },
      },
    },
  });
  // No function uses it: it is in the document because the project's spec does.
  await dev(answers('public.only_in_code'), (app) => void app.get('/custom/notes', (c) => c.json([])), async (_server, document) => {
    assert.deepEqual(Object.keys(document.components.schemas['public.only_in_code'].properties), ['id', 'note']);
  });
  const missing = /\$ref "#\/components\/schemas\/public\.nope" is no table, view, composite type or enum of the database/;
  await assert.rejects(dev(answers('public.nope'), undefined, async () => {}), missing);
  const file = join(folder, 'nope.yaml');
  writeFileSync(file, stringify(answers('public.nope')));
  await assert.rejects(typed('create_project', file), missing);
});

test('events, jobs and emails from code: sent with the change, or not at all', async () => {
  const sent = async () =>
    (await db.owner`SELECT (SELECT count(*)::int FROM ub.jobs WHERE kind = 'from_code' OR payload ->> 'subject' = 'From code') AS jobs,
      (SELECT count(*)::int FROM ub.events WHERE event = 'from_code') AS events`)[0]!;
  assert.deepEqual(await call(codeSide, '/api/rpc/announce', { fail: true }, token), {
    status: 409,
    body: { error: 'sold_out', message: 'Nothing left' },
  });
  assert.deepEqual({ ...(await sent()) }, { jobs: 0, events: 0 });
  assert.equal((await call(codeSide, '/api/rpc/announce', {}, token)).status, 200);
  assert.deepEqual({ ...(await sent()) }, { jobs: 2, events: 1 });
});

test("every user's rows, for an admin: asSystem reads them only if the table's policy lets it", async () => {
  const { token: admin } = await enter(codeSide, 'sign-in/email', { email: 'admin@demo.localhost', password: 'correct-horse-battery' });
  assert.equal((await call(codeSide, '/api/rpc/count_projects', {}, token)).status, 403);
  assert.ok((await call(sqlSide, '/api/rpc/admin_overview', {}, admin)).body.projects > 0);
  // The policy hides every row from the backend's own account too.
  assert.equal((await call(codeSide, '/api/rpc/count_projects', {}, admin)).body, 0);
  await db.owner`CREATE POLICY backend_reads ON public.projects FOR SELECT TO demo_app USING (true)`;
  assert.ok((await call(codeSide, '/api/rpc/count_projects', {}, admin)).body > 0);
  // Only for asSystem: a user still sees their own.
  const other = await enter(codeSide, 'sign-up/email', { email: `moved-${randomUUID()}@example.com`, password: 'correct-horse-battery', name: '' });
  assert.deepEqual((await call(codeSide, '/api/rpc/list_my_projects', {}, other.token)).body, []);
  const [seen] = await codeSide.db.asUser(other.id, (sql) => sql`SELECT count(*)::int AS n FROM public.projects`);
  assert.equal(seen!.n, 0);
});
