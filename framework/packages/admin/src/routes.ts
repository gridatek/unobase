/**
 * The admin API (docs/features/admin.md): the framework's own state of this project (users and their roles, jobs and
 * emails, schedules, files), for the admin pages of an app. For a logged-in user with the `admin` role.
 */
import { readFileSync } from 'node:fs';

import { ApiError, type Db, type TransactionSql } from '@unobase/core';
import { type Context, hasRoleOrThrow, type Router } from '@unobase/core/internal';

/** The role the admin API needs (docs/features/admin.md). */
const ADMIN_ROLE = 'admin';

/** How many rows a list answers at most: the newest, then the older ones (`before`). */
const LIMIT = 100;

const JOB_STATUSES = ['pending', 'running', 'done', 'failed'] as const;

/** The framework's version, from its package.json (the npm package, or framework/packages/admin here). */
const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string })
  .version;

export interface AdminOptions {
  db: Db;
  /** The project's name, in the overview: its database's. */
  project: string;
  /** The roles come from the login server's tokens (`auth.external.roles-claim`), not from `ub.users.role`. */
  tokenRoles: boolean;
  /** How long a query may run (`backend.function-timeout-seconds`). */
  timeoutSeconds: number;
}

/** `/api/admin/...`, for a user with the admin role. */
export function adminRoutes(app: Router, { db, project, tokenRoles, timeoutSeconds }: AdminOptions): void {
  /** What a page shows: stopped once nobody waits for it. */
  const read = <T>(c: Context, work: (sql: TransactionSql) => Promise<T>) =>
    db.asSystem(work, { timeoutSeconds, signal: c.req.raw.signal, name: `GET ${c.req.path}` });
  const change = <T>(work: (sql: TransactionSql) => Promise<T>) => db.asSystem(work, { timeoutSeconds });

  app.use('/api/admin/*', async (c, next) => {
    hasRoleOrThrow(c.state, ADMIN_ROLE);
    await next();
  });

  // Whether everything is fine, at a glance.
  app.get('/api/admin/overview', async (c) => {
    const [row] = await read(c, (sql) => sql<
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
             (SELECT coalesce(sum(size + coalesce(thumbnail_size, 0)), 0)::float8 FROM ub.files) AS file_bytes,
             (SELECT count(*)::int FROM ub.schedules) AS schedules`);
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
  app.get('/api/admin/users', async (c) => {
    const search = c.req.query('search')?.trim() ?? '';
    const pattern = containing(search);
    const users = await read(c, (sql) => sql`
      SELECT u.id, u.email, u.name, u.email_verified AS "emailVerified", coalesce(u.two_factor_enabled, false) AS "twoFactorEnabled",
             u.created_at AS "createdAt", b.banned, CASE WHEN b.banned THEN u.ban_reason END AS "banReason",
             CASE WHEN b.banned THEN u.ban_expires END AS "banExpires",
             EXISTS (SELECT 1 FROM ub.accounts a WHERE a.user_id = u.id AND a.provider_id = 'external') AS external,
             (SELECT max(s.updated_at) FROM ub.sessions s WHERE s.user_id = u.id) AS "lastSeenAt",
             CASE WHEN NOT ${tokenRoles} THEN coalesce(string_to_array(u.role, ','), '{}') END AS roles
      FROM ub.users u
      -- Over, a ban is lifted at the user's next login: Better Auth's.
      CROSS JOIN LATERAL (SELECT coalesce(u.banned AND coalesce(u.ban_expires > now(), true), false) AS banned) b
      WHERE ${search} = '' OR u.email ILIKE ${pattern} OR u.name ILIKE ${pattern}
      ORDER BY u.created_at DESC, u.email
      LIMIT ${LIMIT}`);
    return c.json(users);
  });

  // Gives or takes away one role, and answers those they have now: ub.grant_role / revoke_role
  // (docs/auth/authentication.md, "Roles").
  app.post('/api/admin/users/:id/roles', async (c) => {
    const id = uuid(c.req.param('id'));
    const body = await json(c);
    const role = body['role'];
    const granted = body['granted'];
    if (typeof role !== 'string' || typeof granted !== 'boolean') {
      throw ApiError.badRequest('invalid_body', 'The request body must be {"role": string, "granted": boolean}');
    }
    if (tokenRoles) {
      throw new ApiError(409, 'conflict', "The roles are in the login server's tokens (auth.external.roles-claim): give them there");
    }
    const [user] = await change(async (sql) => {
      const [admin] = await sql<{ last: boolean }[]>`SELECT ub.is_last_admin(${id}) AS last`;
      if (admin!.last && role === ADMIN_ROLE && !granted) {
        throw new ApiError(409, 'conflict', 'This is the last admin: make someone else an admin first');
      }
      await (granted ? sql`SELECT ub.grant_role(${id}, ${role})` : sql`SELECT ub.revoke_role(${id}, ${role})`);
      return sql`SELECT coalesce(string_to_array(role, ','), '{}') AS roles FROM ub.users WHERE id = ${id}`;
    });
    return c.json(user);
  });

  /** The jobs asked for: of one kind, or all but one (exclude); the emails to an address, or a part of it. */
  const jobFilters = (c: Context, sql: TransactionSql) => {
    const kind = c.req.query('kind') ?? '';
    const to = c.req.query('to')?.trim() ?? '';
    return sql`(${kind} = '' OR j.kind = ${kind}) AND j.kind <> ${c.req.query('exclude') ?? ''}
      AND (${to} = '' OR j.payload ->> 'to' ILIKE ${containing(to)})`;
  };

  // The jobs (the newest first), by status too; emails are the jobs of kind send_email (docs/features/email.md).
  app.get('/api/admin/jobs', async (c) => {
    const status = c.req.query('status') ?? '';
    const before = c.req.query('before') || null;
    if (status !== '' && !(JOB_STATUSES as readonly string[]).includes(status)) {
      throw ApiError.badRequest('invalid_status', `status must be one of ${JOB_STATUSES.join(', ')}`);
    }
    if (before !== null && !/^\d{1,18}$/.test(before)) throw notACursor();
    const jobs = await read(c, (sql) => sql`
      SELECT j.id, j.kind, j.status, j.run_as AS "runAs", u.email AS "userEmail", j.attempts,
             j.max_attempts AS "maxAttempts", j.run_at AS "runAt", j.created_at AS "createdAt",
             j.finished_at AS "finishedAt", j.last_error AS "lastError",
             -- Of what a job was given, an email's recipient and subject: the rest may be large, or private.
             CASE WHEN j.kind = 'send_email'
                  THEN jsonb_build_object('to', j.payload -> 'to', 'subject', j.payload -> 'subject') END AS email
      FROM ub.jobs j
      LEFT JOIN ub.users u ON u.id = j.user_id
      WHERE ${jobFilters(c, sql)} AND (${status} = '' OR j.status = ${status}) AND (${before}::bigint IS NULL OR j.id < ${before}::bigint)
      ORDER BY j.id DESC
      LIMIT ${LIMIT + 1}`);
    return c.json({ jobs: jobs.slice(0, LIMIT), older: older(jobs, ({ id }) => String(id)) });
  });

  // Runs all the failed jobs asked for again: after a mail server's outage, say. Of those with one unique key, the
  // newest; none while another waits.
  app.post('/api/admin/jobs/retry', async (c) => {
    const retried = await change((sql) => sql`
      UPDATE ub.jobs
      SET ${retryFields(sql)}
      -- The candidate list can predate a concurrent retry. Recheck the locked row too.
      WHERE status = 'failed' AND id IN (
        SELECT DISTINCT ON (j.unique_key, CASE WHEN j.unique_key IS NULL THEN j.id END) j.id
        FROM ub.jobs j
        WHERE j.status = 'failed' AND ${jobFilters(c, sql)}
          AND NOT EXISTS (SELECT 1 FROM ub.jobs w WHERE w.unique_key = j.unique_key AND w.status = 'pending')
        ORDER BY j.unique_key, CASE WHEN j.unique_key IS NULL THEN j.id END, j.id DESC)`);
    return c.json({ retried: retried.count });
  });

  // Runs a failed job again, now, with its attempts back to zero.
  app.post('/api/admin/jobs/:id/retry', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isSafeInteger(id) || id <= 0) throw ApiError.badRequest('invalid_id', 'The job id must be a number');
    const { count } = await change((sql) => sql`
      UPDATE ub.jobs SET ${retryFields(sql)} WHERE id = ${id} AND status = 'failed'`).catch((e: { code?: string }) => {
      if (e.code !== '23505') throw e;
      throw new ApiError(409, 'conflict', 'Another job with its unique key is already waiting: that one runs');
    });
    if (count === 0) throw ApiError.notFound('No failed job with this id');
    return c.body(null, 204);
  });

  app.get('/api/admin/schedules', async (c) => {
    return c.json(
      await read(c, (sql) => sql`
      SELECT name, cron, kind, payload, next_run_at AS "nextRunAt", last_run_at AS "lastRunAt"
      FROM ub.schedules ORDER BY name`),
    );
  });

  // The files (the newest first), with their owner's address (owner: a part of it): what the database knows, not their
  // content. Their date in UTC, as the storage's: `older` goes in an address, where a `+02:00` would lose its `+`.
  app.get('/api/admin/files', async (c) => {
    const owner = c.req.query('owner')?.trim() ?? '';
    const [at, id] = c.req.query('before') ? fileCursor(c.req.query('before')!) : [null, null];
    const files = await read(c, (sql) => sql`
      SELECT f.id, f.name, f.content_type AS "contentType", f.size::float8 AS size,
             to_char(f.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
             coalesce(u.email, 'Application') AS "ownerEmail"
      FROM ub.files f
      LEFT JOIN ub.users u ON u.id = f.owner_id
      WHERE (${owner} = '' OR u.email ILIKE ${containing(owner)})
        AND (${at}::timestamptz IS NULL OR (f.created_at, f.id) < (${at}::timestamptz, ${id}::uuid))
      ORDER BY f.created_at DESC, f.id DESC
      LIMIT ${LIMIT + 1}`);
    return c.json({ files: files.slice(0, LIMIT), older: older(files, ({ createdAt, id }) => `${createdAt}_${id}`) });
  });
}

/** A job waits again, as a new one. */
const retryFields = (sql: TransactionSql) =>
  sql`status = 'pending', attempts = 0, run_at = now(), locked_until = NULL, finished_at = NULL`;

/** For ILIKE: this text, anywhere. */
const containing = (text: string) => `%${text.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

/** What to ask for next (`before`), when a list has more rows than it answers: its last one's place. */
function older<T>(rows: readonly T[], place: (row: T) => string): string | null {
  return rows.length > LIMIT ? place(rows[LIMIT - 1]!) : null;
}

const notACursor = () => ApiError.badRequest('invalid_before', "before must be a list's older, as it is");

/** Two files may have one time. */
function fileCursor(before: string): [at: string, id: string] {
  const [at = '', id = ''] = before.split('_');
  if (!UUID.test(id) || !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(at)) throw notACursor();
  return [at, id];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuid(value: string): string {
  if (!UUID.test(value)) {
    throw ApiError.badRequest('invalid_id', 'The user id must be a UUID');
  }
  return value;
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
