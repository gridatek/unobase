/**
 * The admin page and its API (docs/admin.md): the framework's own state of this project (users and their roles, jobs
 * and emails, schedules, files), for the builder. Dev mode only for now, and only from this machine: no login of its
 * own yet.
 */
import { readFileSync } from 'node:fs';

import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context, Hono } from 'hono';

import type { UnobaseEnv } from '../context.ts';
import type { Db } from '../db.ts';
import { ApiError } from '../errors.ts';

/** How many rows a list answers at most: the newest. */
const LIMIT = 100;

const JOB_STATUSES = ['pending', 'running', 'done', 'failed'] as const;

/** The framework's version, from its package.json (the npm package, or framework/backend-node here). */
const VERSION = (
  JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }
).version;

/** A loopback address: the request comes from this machine. */
export function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  return address === '::1' || address.startsWith('127.') || address.startsWith('::ffff:127.');
}

export interface AdminOptions {
  db: Db;
  /** The project's name, shown on the page: its database's. */
  project: string;
  /** The page itself (framework/spec/admin.html). */
  page: () => string;
}

/** `GET /admin` (the page) and `/admin/...` (its API). Registered in dev mode only, so otherwise they answer 404. */
export function adminRoutes(app: Hono<UnobaseEnv>, { db, project, page }: AdminOptions): void {
  // Only from this machine: dev mode is the developer's, but its port may be reachable from the network.
  app.use('/admin', localOnly);
  app.use('/admin/*', localOnly);

  app.get('/admin', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.html(page());
  });

  // Whether everything is fine, at a glance.
  app.get('/admin/overview', async (c) => {
    const [row] = await db.sql<
      {
        framework_migration: string | null;
        project_migration: string | null;
        users: number;
        new_users: number;
        jobs: Record<string, number> | null;
        emails: Record<string, number> | null;
        files: number;
        file_bytes: number;
        schedules: number;
      }[]
    >`
      SELECT (SELECT version FROM ub_flyway.schema_history WHERE success AND version IS NOT NULL
              ORDER BY installed_rank DESC LIMIT 1) AS framework_migration,
             (SELECT version FROM private.flyway_schema_history WHERE success AND version IS NOT NULL
              ORDER BY installed_rank DESC LIMIT 1) AS project_migration,
             (SELECT count(*)::int FROM ub_auth.users) AS users,
             (SELECT count(*)::int FROM ub_auth.users WHERE created_at > now() - interval '7 days') AS new_users,
             (SELECT jsonb_object_agg(status, n) FROM (SELECT status, count(*)::int AS n FROM ub_jobs.jobs
              WHERE kind <> 'send_email' GROUP BY status) j) AS jobs,
             (SELECT jsonb_object_agg(status, n) FROM (SELECT status, count(*)::int AS n FROM ub_jobs.jobs
              WHERE kind = 'send_email' GROUP BY status) e) AS emails,
             (SELECT count(*)::int FROM ub_storage.files) AS files,
             (SELECT coalesce(sum(size), 0)::float8 FROM ub_storage.files) AS file_bytes,
             (SELECT count(*)::int FROM ub_jobs.schedules) AS schedules`;
    const counts = (byStatus: Record<string, number> | null) =>
      Object.fromEntries(JOB_STATUSES.map((s) => [s, byStatus?.[s] ?? 0]));
    return c.json({
      project,
      framework: { version: VERSION, migration: row!.framework_migration },
      projectMigration: row!.project_migration,
      users: { total: row!.users, lastSevenDays: row!.new_users },
      jobs: counts(row!.jobs),
      emails: counts(row!.emails),
      files: { total: row!.files, bytes: row!.file_bytes },
      schedules: row!.schedules,
    });
  });

  // The users (the newest first; search: part of the address or the name), with their roles.
  app.get('/admin/users', async (c) => {
    const search = c.req.query('search')?.trim() ?? '';
    const pattern = `%${search.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const users = await db.sql`
      SELECT u.id, u.email, u.name, u.email_verified, u.two_factor_enabled, u.created_at,
             EXISTS (SELECT 1 FROM ub_auth.accounts a WHERE a.user_id = u.id AND a.provider_id = 'external') AS external,
             (SELECT max(s.updated_at) FROM ub_auth.sessions s WHERE s.user_id = u.id) AS last_seen_at,
             coalesce((SELECT jsonb_agg(jsonb_build_object('role', r.role, 'app', r.app) ORDER BY r.app NULLS FIRST, r.role)
                       FROM ub_auth.user_roles r WHERE r.user_id = u.id), '[]') AS roles
      FROM ub_auth.users u
      WHERE ${search} = '' OR u.email ILIKE ${pattern} OR u.name ILIKE ${pattern}
      ORDER BY u.created_at DESC, u.email
      LIMIT ${LIMIT}`;
    return c.json(users);
  });

  // Gives or takes away a role: ub_auth.grant_role / revoke_role (docs/authentication.md, "Roles").
  app.post('/admin/users/:id/roles', async (c) => {
    const id = uuid(c.req.param('id'));
    const body = await json(c);
    const role = body['role'];
    const app = body['app'] ?? null;
    const granted = body['granted'];
    if (typeof role !== 'string' || (app !== null && typeof app !== 'string') || typeof granted !== 'boolean') {
      throw ApiError.badRequest(
        'invalid_body',
        'The request body must be {"role": string, "app"?: string, "granted": boolean}',
      );
    }
    await exists(db, id);
    try {
      if (granted) await db.sql`SELECT ub_auth.grant_role(${id}, ${role}, ${app})`;
      else await db.sql`SELECT ub_auth.revoke_role(${id}, ${role}, ${app})`;
    } catch (e) {
      if ((e as { code?: string }).code === 'P0002') throw ApiError.notFound((e as Error).message);
      throw e;
    }
    return c.body(null, 204);
  });

  // The jobs (the newest first), by status and kind, or all but one kind (exclude); emails are the jobs of kind
  // send_email (docs/email.md).
  app.get('/admin/jobs', async (c) => {
    const status = c.req.query('status') ?? '';
    const kind = c.req.query('kind') ?? '';
    const exclude = c.req.query('exclude') ?? '';
    if (status !== '' && !(JOB_STATUSES as readonly string[]).includes(status)) {
      throw ApiError.badRequest('invalid_status', `status must be one of ${JOB_STATUSES.join(', ')}`);
    }
    const jobs = await db.sql`
      -- The id as a number in JSON (a bigint is a string in postgres.js): exact up to 2^53.
      SELECT j.id::float8 AS id, j.kind, j.status, j.run_as, u.email AS user_email, j.attempts, j.max_attempts, j.run_at,
             j.created_at, j.finished_at, j.last_error,
             -- An email's recipient and subject, not its body.
             CASE WHEN j.kind = 'send_email' THEN jsonb_build_object('to', j.payload -> 'to', 'subject', j.payload -> 'subject')
                  ELSE j.payload END AS payload
      FROM ub_jobs.jobs j
      LEFT JOIN ub_auth.users u ON u.id = j.user_id
      WHERE (${status} = '' OR j.status = ${status}) AND (${kind} = '' OR j.kind = ${kind}) AND j.kind <> ${exclude}
      ORDER BY j.id DESC
      LIMIT ${LIMIT}`;
    return c.json(jobs);
  });

  // Runs a failed job again, now, with its attempts back to zero.
  app.post('/admin/jobs/:id/retry', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isSafeInteger(id) || id <= 0) throw ApiError.badRequest('invalid_id', 'The job id must be a number');
    const rows = await db.sql`
      UPDATE ub_jobs.jobs
      SET status = 'pending', attempts = 0, run_at = now(), locked_until = NULL, finished_at = NULL
      WHERE id = ${id} AND status = 'failed'
      RETURNING id`;
    if (rows.length === 0) throw ApiError.notFound('No failed job with this id');
    return c.body(null, 204);
  });

  app.get('/admin/schedules', async (c) => {
    return c.json(
      await db.sql`
      SELECT name, cron, kind, payload, next_run_at, last_run_at FROM ub_jobs.schedules ORDER BY name`,
    );
  });

  // The files (the newest first), with their owner's address: what the database knows, not their content.
  app.get('/admin/files', async (c) => {
    return c.json(
      await db.sql`
      SELECT f.id, f.name, f.content_type, f.size::float8 AS size, f.created_at, u.email AS owner_email
      FROM ub_storage.files f
      JOIN ub_auth.users u ON u.id = f.owner_id
      ORDER BY f.created_at DESC
      LIMIT ${LIMIT}`,
    );
  });
}

async function localOnly(c: Context<UnobaseEnv>, next: () => Promise<void>): Promise<void> {
  if (!isLoopback(getConnInfo(c).remote.address)) {
    throw new ApiError(403, 'forbidden', 'The admin page answers only on this machine (docs/admin.md)');
  }
  await next();
}

function uuid(value: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw ApiError.badRequest('invalid_id', 'The user id must be a UUID');
  }
  return value;
}

async function exists(db: Db, id: string): Promise<void> {
  const [row] = await db.sql`SELECT 1 FROM ub_auth.users WHERE id = ${id}`;
  if (!row) throw ApiError.notFound('No user with this id');
}

async function json(c: Context): Promise<Record<string, unknown>> {
  const value: unknown = await c.req.json().catch(() => undefined);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw ApiError.badRequest('invalid_body', 'The request body must be a JSON object');
  }
  return value as Record<string, unknown>;
}
