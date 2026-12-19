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

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { auth } from '../../auth/src/index.ts';
import { requireRole, requireUser, sqlOptions } from '../../hono/src/index.ts';
import { openapi } from '../../openapi/src/index.ts';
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
  /rpc/create_project:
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
  sqlSide = await start({ env: db.env(), features: [auth(), rpc()], handleSignals: false });
  folder = mkdtempSync(join(tmpdir(), 'unobase-moved-'));
  writeFileSync(join(folder, 'openapi.yaml'), SPEC);
  codeSide = await start({
    env: { ...db.env(), 'openapi.file': join(folder, 'openapi.yaml') },
    features: [auth(), rpc(), openapi()],
    handleSignals: false,
    configure: (app, { db }) => {
      app.post('/rpc/create_project', async (c) => {
        const user = requireUser(c);
        const { project_name } = await c.req.json();

        const [row] = await db.asUser(
          user.id,
          (sql) => sql`
            INSERT INTO protected.projects (owner_id, name)
            VALUES (ub_auth.user_id(), ${project_name.trim()})
            RETURNING to_json(projects) AS project`,
          sqlOptions(c),
        );
        return c.json(row!.project);
      });
      // With its events, jobs and emails, in the same transaction.
      app.post('/rpc/announce', async (c) => {
        const user = requireUser(c);
        const { fail } = await c.req.json();
        await db.asUser(user.id, async (sql) => {
          await sql`SELECT ub_jobs.enqueue('from_code', ${sql.json({ id: 1 })})`;
          await sql`SELECT ub_realtime.notify_user(ub_auth.user_id(), 'from_code', ${sql.json({ id: 1 })})`;
          await sql`SELECT ub_email.send_to_user(ub_auth.user_id(), 'From code', 'Hello')`;
          if (fail) throw new ApiError(409, 'sold_out', 'Nothing left');
        });
        return c.json(true);
      });
      // Every user's rows, for an admin: SECURITY DEFINER in SQL.
      app.post('/rpc/count_projects', async (c) => {
        requireRole(c, 'admin');
        const [row] = await db.asSystem((sql) => sql`SELECT count(*)::int AS projects FROM protected.projects`);
        return c.json(row!.projects);
      });
    },
  });
  const signup = await call(sqlSide, '/auth/signup', { email: `moved-${randomUUID()}@example.com`, password: 'correct-horse-battery' });
  token = signup.body.token;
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

test('the moved function: the same project, the same errors', async () => {
  // The date's form, +00:00 included; PostgreSQL drops the last zeros of its microseconds.
  const shape = ({ status, body }: { status: number; body: any }) => ({
    status,
    body: body.id ? { ...body, id: 'uuid', created_at: body.created_at.replace(/\d/g, '0').replace(/\.0+/, '') } : body,
  });
  const both = async (args: object | string, auth?: string) => {
    const [fromSql, fromCode] = [await call(sqlSide, '/rpc/create_project', args, auth), await call(codeSide, '/rpc/create_project', args, auth)];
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
  const number = await call(codeSide, '/rpc/create_project', { project_name: 5 }, token);
  assert.deepEqual(number, { status: 400, body: { error: 'invalid_input', message: 'project_name must be string' } });
});

test('events, jobs and emails from code: sent with the change, or not at all', async () => {
  const sent = async () =>
    (await db.owner`SELECT (SELECT count(*)::int FROM ub_jobs.jobs WHERE kind = 'from_code' OR payload ->> 'subject' = 'From code') AS jobs,
      (SELECT count(*)::int FROM ub_realtime.events WHERE event = 'from_code') AS events`)[0]!;
  assert.deepEqual(await call(codeSide, '/rpc/announce', { fail: true }, token), {
    status: 409,
    body: { error: 'sold_out', message: 'Nothing left' },
  });
  assert.deepEqual({ ...(await sent()) }, { jobs: 0, events: 0 });
  assert.equal((await call(codeSide, '/rpc/announce', {}, token)).status, 200);
  assert.deepEqual({ ...(await sent()) }, { jobs: 2, events: 1 });
});

test("every user's rows, for an admin: asSystem reads them only if the table's policy lets it", async () => {
  const login = await call(codeSide, '/auth/login', { email: 'admin@demo.localhost', password: 'correct-horse-battery' });
  const admin = login.body.token;
  assert.equal((await call(codeSide, '/rpc/count_projects', {}, token)).status, 403);
  assert.ok((await call(sqlSide, '/rpc/admin_overview', {}, admin)).body.projects > 0);
  // The policy hides every row from the backend's own account too.
  assert.equal((await call(codeSide, '/rpc/count_projects', {}, admin)).body, 0);
  await db.owner`CREATE POLICY backend_reads ON protected.projects FOR SELECT TO demo_app USING (true)`;
  assert.ok((await call(codeSide, '/rpc/count_projects', {}, admin)).body > 0);
  // Only for asSystem: a user still sees their own.
  const other = await call(codeSide, '/auth/signup', { email: `moved-${randomUUID()}@example.com`, password: 'correct-horse-battery' });
  assert.deepEqual((await call(codeSide, '/rpc/list_my_projects', {}, other.body.token)).body, []);
  const [seen] = await codeSide.db.asUser(other.body.user.id, (sql) => sql`SELECT count(*)::int AS n FROM protected.projects`);
  assert.equal(seen!.n, 0);
});
