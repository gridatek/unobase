/**
 * The routes of docs/get-started/sql-to-node.md, in Hono: a SQL function rewritten in Node, at an address of its own.
 * Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';
import { z } from 'zod';

import type { Tables } from '../../../../projects/demo/shared/types.ts';
import { auth } from '../../auth/src/index.ts';
import { rpc } from '../../rpc/src/index.ts';
import { ApiError } from '../src/index.ts';

let db: Database;
let server: RunningServer;
let token: string;

/** The guide's step 1. */
const NewProject = z.object({ name: z.string().trim() });

before(async () => {
  db = await startDatabase();
  server = await start({
    env: db.env(),
    features: [auth(), rpc()],
    configure: (app, ub) => {
      app.post('/api/projects', async (c) => {
        const given = NewProject.safeParse(await c.req.json());
        if (!given.success) throw ApiError.badRequest('invalid_input', z.prettifyError(given.error));

        const [project] = await ub.db.transaction(
          (sql) => sql<Tables<'projects'>[]>`
            INSERT INTO public.projects (owner_id, name)
            VALUES (ub.user_id(), ${given.data.name})
            RETURNING *`,
        );
        return c.json(project, 201);
      });
      // With its events, jobs and emails, in the same transaction.
      app.post('/api/announcements', async (c) => {
        const user = ub.getCurrentUserOrThrow();
        const { fail } = await c.req.json<{ fail: boolean }>();
        await ub.db.transaction(async (sql) => {
          await sql`UPDATE public.projects SET name = 'Announced' WHERE owner_id = ${user.id}`;
          await ub.enqueueJob('from_code', { id: 1 });
          await ub.notifyUser(user.id, 'from_code', { id: 1 });
          await ub.sendEmail(user.email, 'From code', 'Hello');
          if (fail) throw new ApiError(409, 'sold_out', 'Nothing left');
        });
        return c.json(true);
      });
      // Every user's rows, for an admin: SECURITY DEFINER in SQL.
      app.get('/api/project-count', async (c) => {
        ub.hasRoleOrThrow('admin');
        const [row] = await ub.db.asSystem((sql) => sql`SELECT count(*)::int AS projects FROM public.projects`);
        return c.json(row!.projects);
      });
    },
  });
  ({ token } = await enter('sign-up/email', { email: `node-${randomUUID()}@example.com`, password: 'correct-horse-battery', name: '' }));
});

after(async () => {
  await server?.close();
  await db?.stop();
});

async function call(path: string, body: unknown, auth?: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`http://localhost:${server.port}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

/** A login or a signup: the user, and their session's token. */
async function enter(path: string, body: object): Promise<{ id: string; token: string }> {
  const headers = { 'Content-Type': 'application/json' };
  const response = await fetch(`http://localhost:${server.port}/api/auth/${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const { user } = (await response.json()) as { user: { id: string } };
  return { id: user.id, token: response.headers.get('set-auth-token')! };
}

test('the rewritten function: its own address, arguments and answer, next to the SQL function', async () => {
  const { status, body } = await call('/api/projects', { name: ' Website ' }, token);
  assert.deepEqual([status, body.name, Object.keys(body).sort()], [201, 'Website', ['created_at', 'id', 'name', 'owner_id', 'summary']]);
  // The SQL function isn't concerned, and reads the same rows.
  assert.equal((await call('/api/rpc/create_project', { project_name: 'Blog' }, token)).body.name, 'Blog');
  assert.deepEqual((await call('/api/rpc/list_my_projects', {}, token)).body[0], body);
  // No login; a name the table refuses (its constraint).
  assert.equal((await call('/api/projects', { name: 'x' })).status, 401);
  const refused = await call('/api/projects', { name: ' ' }, token);
  assert.deepEqual([refused.status, refused.body.constraint], [400, 'projects_name_check']);
  // Its arguments, checked by the route: a 400 that says which one.
  for (const args of [{}, [], null, { name: 5 }]) {
    const { status, body } = await call('/api/projects', args, token);
    assert.deepEqual([status, body.error], [400, 'invalid_input'], JSON.stringify(args));
  }
  assert.match((await call('/api/projects', {}, token)).body.message, /name/);
  assert.equal((await call('/api/projects', '{"name":', token)).status, 400);
});

test('events, jobs and emails from code: sent with the change, or not at all', async () => {
  const sent = async () =>
    (await db.owner`SELECT (SELECT count(*)::int FROM ub.jobs WHERE kind = 'from_code' OR payload ->> 'subject' = 'From code') AS jobs,
      (SELECT count(*)::int FROM ub.events WHERE event = 'from_code') AS events`)[0]!;
  assert.deepEqual(await call('/api/announcements', { fail: true }, token), {
    status: 409,
    body: { error: 'sold_out', message: 'Nothing left' },
  });
  assert.deepEqual({ ...(await sent()) }, { jobs: 0, events: 0 });
  assert.equal((await call('/api/announcements', {}, token)).status, 200);
  assert.deepEqual({ ...(await sent()) }, { jobs: 2, events: 1 });
});

test("every user's rows, for an admin: asSystem reads them only if the table's policy lets it", async () => {
  const { token: admin } = await enter('sign-in/email', { email: 'admin@demo.localhost', password: 'correct-horse-battery' });
  assert.equal((await call('/api/project-count', undefined, token)).status, 403);
  assert.ok((await call('/api/rpc/admin_overview', {}, admin)).body.projects > 0);
  // The policy hides every row from the backend's own account too.
  assert.equal((await call('/api/project-count', undefined, admin)).body, 0);
  await db.owner`CREATE POLICY backend_reads ON public.projects FOR SELECT USING (NOT ub.is_authenticated() AND NOT ub.is_anonymous())`;
  assert.ok((await call('/api/project-count', undefined, admin)).body > 0);
  // Only for asSystem: a user still sees their own.
  const other = await enter('sign-up/email', { email: `node-${randomUUID()}@example.com`, password: 'correct-horse-battery', name: '' });
  assert.deepEqual((await call('/api/rpc/list_my_projects', {}, other.token)).body, []);
  const [seen] = await server.db.asUser(other.id, (sql) => sql`SELECT count(*)::int AS n FROM public.projects`);
  assert.equal(seen!.n, 0);
});
