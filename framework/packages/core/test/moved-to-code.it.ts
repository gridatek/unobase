/**
 * The example of docs/get-started/sql-to-node.md: the demo's create_project moved to code answers what the SQL function
 * answers, to the same calls. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';
import { z } from 'zod';

import { auth } from '../../auth/src/index.ts';
import { rpc } from '../../rpc/src/index.ts';
import { ApiError } from '../src/index.ts';

let db: Database;
let sqlSide: RunningServer;
let codeSide: RunningServer;
let token: string;

/** The guide's step 1. */
const Arguments = z.object({ project_name: z.string() });

before(async () => {
  db = await startDatabase();
  sqlSide = await start({ env: db.env(), features: [auth(), rpc()] });
  codeSide = await start({
    env: db.env(),
    features: [auth(), rpc()],
    configure: (app, { db }) => {
      app.post('/api/rpc/create_project', async (c) => {
        const given = Arguments.safeParse(await c.req.json());
        if (!given.success) throw ApiError.badRequest('invalid_input', z.prettifyError(given.error));

        const [row] = await c.var.unobase.db.transaction(
          (sql) => sql`
            INSERT INTO public.projects (owner_id, name)
            VALUES (ub.user_id(), ${given.data.project_name.trim()})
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
  // Its arguments, checked by the route: a 400 for the same calls, that says which one.
  for (const args of [{}, [], null, { project_name: 5 }]) {
    const { status, body } = await call(codeSide, '/api/rpc/create_project', args, token);
    assert.deepEqual([status, body.error], [400, 'invalid_input'], JSON.stringify(args));
  }
  assert.match((await call(codeSide, '/api/rpc/create_project', {}, token)).body.message, /project_name/);
  assert.equal((await call(codeSide, '/api/rpc/create_project', '{"project_name":', token)).status, 400);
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
