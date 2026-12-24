/**
 * The admin API (docs/features/admin.md), for the framework's admin app (framework/apps/admin-frontend): the framework's own state
 * of this project (users and their roles, jobs and emails, schedules, files). For a logged-in user with the `admin`
 * role; in dev mode on the developer's machine (the local environment, from this machine), without logging in.
 */
import { readFileSync } from 'node:fs';

import { ApiError, type Db } from '@unobase/core';
import { type Context, requireRole, type Router } from '@unobase/core/internal';

/** The role the admin API needs outside dev mode (docs/features/admin.md). */
export const ADMIN_ROLE = 'admin';

/** How many rows a list answers at most: the newest. */
const LIMIT = 100;

const JOB_STATUSES = ['pending', 'running', 'done', 'failed'] as const;

/** The framework's version, from its package.json (the npm package, or framework/packages/admin here). */
const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string })
  .version;

/** A loopback address: the connection comes from this machine (perhaps from a proxy on it). */
export function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  return address === '::1' || address.startsWith('127.') || address.startsWith('::ffff:127.');
}

/** Headers a proxy adds: their request came through one. */
const PROXY_HEADERS = ['forwarded', 'x-forwarded-for', 'x-real-ip'];

/**
 * A request from this machine, not through a proxy: a loopback address, and no `Forwarded`, `X-Forwarded-For` or
 * `X-Real-IP` (nginx may send only that one). A proxy on this machine (Caddy, nginx, a dev server's) connects from
 * loopback whoever the browser is.
 */
export function fromThisMachine(c: Context): boolean {
  const headers = c.req.raw.headers;
  return isLoopback(c.remoteAddress) && !PROXY_HEADERS.some((name) => headers.has(name));
}

export interface AdminOptions {
  db: Db;
  /** The project's name, shown on the page: its database's. */
  project: string;
  /** Dev mode: with `environment` local, open to requests from this machine, without logging in. */
  devMode: boolean;
  /** The environment (UB_ENV): dev mode elsewhere (debugging) still needs a login. */
  environment: string;
}

/** `/admin/api/...`, for a user with the admin role, or in dev mode on the developer's machine. */
export function adminRoutes(app: Router, { db, project, devMode, environment }: AdminOptions): void {
  app.use('/admin/api/*', async (c, next) => {
    // Dev mode is the developer's, on their machine: its port may be reachable from the network, and a production
    // server debugged in dev mode is behind a proxy on its machine. Neither gets in without a login.
    if (!(devMode && environment === 'local' && fromThisMachine(c))) requireRole(c.state, ADMIN_ROLE);
    await next();
  });

  // Whether everything is fine, at a glance.
  app.get('/admin/api/overview', async (c) => {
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
      SELECT (SELECT version FROM ub.flyway_schema_history WHERE success AND version IS NOT NULL
              ORDER BY installed_rank DESC LIMIT 1) AS framework_migration,
             (SELECT version FROM public.flyway_schema_history WHERE success AND version <> '0'
              ORDER BY installed_rank DESC LIMIT 1) AS project_migration,
             (SELECT count(*)::int FROM ub.users) AS users,
             (SELECT count(*)::int FROM ub.users WHERE created_at > now() - interval '7 days') AS new_users,
             (SELECT jsonb_object_agg(status, n) FROM (SELECT status, count(*)::int AS n FROM ub.jobs
              WHERE kind <> 'send_email' GROUP BY status) j) AS jobs,
             (SELECT jsonb_object_agg(status, n) FROM (SELECT status, count(*)::int AS n FROM ub.jobs
              WHERE kind = 'send_email' GROUP BY status) e) AS emails,
             (SELECT count(*)::int FROM ub.files) AS files,
             (SELECT coalesce(sum(size), 0)::float8 FROM ub.files) AS file_bytes,
             (SELECT count(*)::int FROM ub.schedules) AS schedules`;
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
  app.get('/admin/api/users', async (c) => {
    const search = c.req.query('search')?.trim() ?? '';
    const pattern = `%${search.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const users = await db.sql`
      SELECT u.id, u.email, u.name, u.email_verified AS "emailVerified", u.two_factor_enabled AS "twoFactorEnabled",
             u.created_at AS "createdAt", b.banned, CASE WHEN b.banned THEN u.ban_reason END AS "banReason",
             CASE WHEN b.banned THEN u.ban_expires END AS "banExpires",
             e.external,
             (SELECT max(s.updated_at) FROM ub.sessions s WHERE s.user_id = u.id) AS "lastSeenAt",
             coalesce((SELECT jsonb_agg(jsonb_build_object('role', r.role, 'app', r.app) ORDER BY r.app NULLS FIRST, r.role)
                       FROM (SELECT unnest(string_to_array(u.role, ',')) AS role, NULL AS app WHERE NOT e.external
                             UNION ALL SELECT ur.role, ur.app FROM ub.user_roles ur WHERE ur.user_id = u.id) r), '[]') AS roles
      FROM ub.users u
      CROSS JOIN LATERAL (
        SELECT EXISTS (SELECT 1 FROM ub.accounts a WHERE a.user_id = u.id AND a.provider_id = 'external') AS external) e
      -- Over, a ban is lifted at the user's next login: Better Auth's.
      CROSS JOIN LATERAL (SELECT u.banned AND coalesce(u.ban_expires > now(), true) AS banned) b
      WHERE ${search} = '' OR u.email ILIKE ${pattern} OR u.name ILIKE ${pattern}
      ORDER BY u.created_at DESC, u.email
      LIMIT ${LIMIT}`;
    return c.json(users);
  });

  // Gives or takes away a role: ub.grant_role / revoke_role (docs/auth/authentication.md, "Roles").
  app.post('/admin/api/users/:id/roles', async (c) => {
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
    if (granted) await db.sql`SELECT ub.grant_role(${id}, ${role}, ${app})`;
    else await db.sql`SELECT ub.revoke_role(${id}, ${role}, ${app})`;
    return c.body(null, 204);
  });

  // The jobs (the newest first), by status and kind, or all but one kind (exclude); emails are the jobs of kind
  // send_email (docs/features/email.md).
  app.get('/admin/api/jobs', async (c) => {
    const status = c.req.query('status') ?? '';
    const kind = c.req.query('kind') ?? '';
    const exclude = c.req.query('exclude') ?? '';
    if (status !== '' && !(JOB_STATUSES as readonly string[]).includes(status)) {
      throw ApiError.badRequest('invalid_status', `status must be one of ${JOB_STATUSES.join(', ')}`);
    }
    const jobs = await db.sql`
      SELECT j.id, j.kind, j.status, j.run_as AS "runAs", u.email AS "userEmail", j.attempts,
             j.max_attempts AS "maxAttempts", j.run_at AS "runAt", j.created_at AS "createdAt",
             j.finished_at AS "finishedAt", j.last_error AS "lastError",
             -- An email's recipient and subject, not its body.
             CASE WHEN j.kind = 'send_email' THEN jsonb_build_object('to', j.payload -> 'to', 'subject', j.payload -> 'subject')
                  ELSE j.payload END AS payload
      FROM ub.jobs j
      LEFT JOIN ub.users u ON u.id = j.user_id
      WHERE (${status} = '' OR j.status = ${status}) AND (${kind} = '' OR j.kind = ${kind}) AND j.kind <> ${exclude}
      ORDER BY j.id DESC
      LIMIT ${LIMIT}`;
    return c.json(jobs);
  });

  // Runs a failed job again, now, with its attempts back to zero.
  app.post('/admin/api/jobs/:id/retry', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isSafeInteger(id) || id <= 0) throw ApiError.badRequest('invalid_id', 'The job id must be a number');
    const rows = await db.sql`
      UPDATE ub.jobs
      SET status = 'pending', attempts = 0, run_at = now(), locked_until = NULL, finished_at = NULL
      WHERE id = ${id} AND status = 'failed'
      RETURNING id`;
    if (rows.length === 0) throw ApiError.notFound('No failed job with this id');
    return c.body(null, 204);
  });

  app.get('/admin/api/schedules', async (c) => {
    return c.json(
      await db.sql`
      SELECT name, cron, kind, payload, next_run_at AS "nextRunAt", last_run_at AS "lastRunAt"
      FROM ub.schedules ORDER BY name`,
    );
  });

  // The files (the newest first), with their owner's address: what the database knows, not their content.
  app.get('/admin/api/files', async (c) => {
    return c.json(
      await db.sql`
      SELECT f.id, f.name, f.content_type AS "contentType", f.size::float8 AS size, f.created_at AS "createdAt",
             u.email AS "ownerEmail"
      FROM ub.files f
      JOIN ub.users u ON u.id = f.owner_id
      ORDER BY f.created_at DESC
      LIMIT ${LIMIT}`,
    );
  });
}

function uuid(value: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw ApiError.badRequest('invalid_id', 'The user id must be a UUID');
  }
  return value;
}

async function exists(db: Db, id: string): Promise<void> {
  const [row] = await db.sql`SELECT 1 FROM ub.users WHERE id = ${id}`;
  if (!row) throw ApiError.notFound('No user with this id');
}

async function json(c: Context): Promise<Record<string, unknown>> {
  const value: unknown = await c.req.json().catch((e: unknown) => {
    if (e instanceof ApiError) throw e;
  });
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw ApiError.badRequest('invalid_body', 'The request body must be a JSON object');
  }
  return value as Record<string, unknown>;
}
