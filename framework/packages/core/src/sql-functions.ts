import type postgres from 'postgres';

import type { PoolDb, TransactionSql } from './db.ts';
import { DOCS } from './docs.ts';
import { checkCustomEmail, type EmailTexts } from './email-templates.ts';

/**
 * The functions of SQL's `ub`, by the same names: `ub.send_email()` is `ub.sendEmail()`. PostgreSQL checks the arguments,
 * and a wrong one is an error with its message (a 400 in a route).
 *
 * Inside a transaction (`ub.db.transaction`, `ub.db.asSystem`), they are part of it: kept with the change, or not at all.
 * On their own, they run as the request's caller, or as who the job runs as.
 */
export interface SqlFunctions {
  /** Claim the caller's temporary upload inside the transaction that saves its reference. */
  claimUpload(fileId: string, bucket: string, applicationOwned?: boolean): Promise<boolean>;
  /**
   * A link to a private file that works without a login, for so many seconds. Null: not a file of the caller. For another's,
   * once your code has checked: `ub.db.asSystem(() => ub.temporaryUrl(id, 3600))`. (docs/features/storage.md)
   */
  temporaryUrl(fileId: string, seconds: number): Promise<string | null>;
  /** A public path or null for a private or unknown file. */
  publicPath(fileId: string): Promise<string | null>;
  /** The public thumbnail path, falling back to the full picture. */
  thumbnailPath(fileId: string): Promise<string | null>;
  /** A ready-to-use public URL, or null for a private or unknown file. */
  publicUrl(fileId: string): Promise<string | null>;
  /** The thumbnail URL, falling back to the public file URL. */
  thumbnailUrl(fileId: string): Promise<string | null>;
  /** Sends an email once the change is saved. The job's id. (docs/features/email.md) */
  sendEmail(recipient: string, subject: string, body: string, html?: string): Promise<number>;
  /** Sends an email to a user, by id. Null, and nothing sent: their address was made up at signup. */
  sendEmailToUser(userId: string, subject: string, body: string, html?: string): Promise<number | null>;
  /**
   * Sends one of your own emails, `email.custom.<name>` in unobase.yaml, once the change is saved: with these values, in
   * this locale (none: `default-locale`). The job's id. (docs/features/email.md)
   */
  sendTemplate(recipient: string, template: string, values?: TemplateValues, locale?: string | null): Promise<number>;
  /** Sends one of your own emails to a user, by id, in their locale. Null, and nothing sent: their address was made up at signup. */
  sendTemplateToUser(userId: string, template: string, values?: TemplateValues): Promise<number | null>;
  /** A user's locale, as the app gave it, e.g. `fr`. Null: it never did. (docs/features/translations.md) */
  userLocale(userId: string): Promise<string | null>;
  /** Adds a background job, which runs once the change is saved. Its id. (docs/features/jobs.md) */
  enqueueJob(kind: string, payload?: object, options?: JobOptions): Promise<number>;
  /** Sends a notification to each of a user's devices once the change is saved. How many devices: 0, nobody will see it. (docs/features/push.md) */
  sendPush(userId: string, title: string, body?: string, url?: string): Promise<number>;
  /** Sends to everyone in a channel, once the change is saved, and to who comes back later. (docs/features/realtime.md) */
  publish(channel: string, event: string, payload?: object): Promise<void>;
  /** The same, to a user's own channel. */
  notifyUser(userId: string, event: string, payload?: object): Promise<void>;
  /** Sends to everyone in a channel now, once the change is saved. Not kept for who is away. Anywhere, in a timer too. */
  broadcast(channel: string, event: string, payload?: object): Promise<void>;
  /** Asks the rule of a channel again now, for one user or for everyone in it: whoever it refuses is out. Anywhere too. */
  recheckChannel(channel: string, userId?: string): Promise<void>;

  /**
   * The changes of a row in the audit log, the newest first: its primary key by name, `{ id }`, a `bigint` past 2^53 as a
   * BigInt. For anyone who calls it: check them first. (docs/database/audit-log.md)
   */
  rowHistory(tableName: string, rowKey: object): Promise<RowChange[]>;

  /** Adds a job at each time of `cron` (UTC), as the application. The next one. (docs/features/jobs.md) */
  scheduleJob(name: string, cron: string, kind: string, payload?: object): Promise<string>;
  /** Removes a schedule, as the application. False: there was none. */
  unscheduleJob(name: string): Promise<boolean>;
  /** Gives a user a role, as the application, whoever is calling: check them first. (docs/auth/authentication.md) */
  grantRole(userId: string, role: string): Promise<void>;
  /** Takes a role from a user, as the application, whoever is calling: check them first. */
  revokeRole(userId: string, role: string): Promise<void>;
}

/** What an email's template has as `{{ name }}`. */
export type TemplateValues = Readonly<Record<string, string | number>>;

/** The last arguments of `ub.enqueue_job()`, which SQL gives by name too. */
export interface JobOptions {
  /** Not before this time. Default: now. */
  runAt?: Date | string;
  /** One job waits per key: another isn't added, and the waiting one's id is returned. */
  uniqueKey?: string;
  /** From 1 to 100. Default: 5. */
  maxAttempts?: number;
  /** Someone waits for it: it goes before the jobs that aren't urgent. Default: false. */
  urgent?: boolean;
}

/** An entry of the audit log (docs/database/audit-log.md). In its values, a whole number past 2^53 is its text. */
export interface RowChange {
  id: number;
  /** In ISO 8601: `new Date(createdAt)`. The same for all the changes of a transaction. */
  createdAt: string;
  tableName: string;
  /** The row's primary key, by name. */
  rowKey: Record<string, unknown>;
  /** Its key after the change, when it changed. */
  newRowKey: Record<string, unknown> | null;
  change: 'insert' | 'update' | 'delete';
  /** What it was: the columns that changed, or the whole row when deleted. Null for a new one. */
  oldValues: Record<string, unknown> | null;
  /** What it is: the columns that changed, or the whole row when new. Null for a deleted one. */
  newValues: Record<string, unknown> | null;
  /** Null: the application (a job, a migration, `asSystem`), or a visitor. */
  userId: string | null;
  /** The admin who was acting as this user. */
  impersonatedBy: string | null;
}

/** TypeScript doesn't have them yet: a number's text in the JSON, given and read as it is. */
const { parse, rawJSON } = JSON as unknown as {
  parse(text: string, revive: (key: string, value: unknown, context: { source?: string }) => unknown): unknown;
  rawJSON(text: string): unknown;
};
/** JSON where a whole number past 2^53 is a BigInt when written, and its text once read: rounded, it would be another row's key. */
const exactJson = {
  write: (value: object) => JSON.stringify(value, (_, part: unknown) => (typeof part === 'bigint' ? rawJSON(String(part)) : part)),
  read: (text: string) => parse(text, (_, part, { source }) => (Number.isInteger(part) && !Number.isSafeInteger(part) ? source : part)),
};

type Query = (sql: TransactionSql) => Promise<{ value?: unknown }[]>;

export function sqlFunctions(db: PoolDb, emails: EmailTexts): SqlFunctions {
  const asCaller = async <T>(name: string, query: Query) => (await db.joined(`ub.${name}()`, query))[0]!.value as T;
  const asAnyone = (query: Query) => db.joined(null, query);
  const asSystem = async <T>(query: Query) => (await db.asSystem(query))[0]!.value as T;
  // A missing argument is null: PostgreSQL says which one it wants. postgres.js would refuse `undefined` without a name.
  const given = <T>(value: T | undefined): T | null => value ?? null;
  const json = (sql: TransactionSql, payload: object) => sql.json(payload as postgres.JSONValue);
  /** A mistake is an error now; from SQL, which doesn't know the templates, it is the job's, by the same rule. */
  const checkTemplate = (name: string, template: string, values: TemplateValues) => {
    try {
      checkCustomEmail(emails, template, values);
    } catch (e) {
      throw new Error(`ub.${name}(): ${(e as Error).message} (${DOCS}/features/email.md)`);
    }
  };

  return {
    claimUpload: (fileId, bucket, applicationOwned = false) =>
      asCaller('claimUpload', (sql) => sql`SELECT ub.claim_upload(${given(fileId)}, ${given(bucket)}, ${applicationOwned}) AS value`),
    temporaryUrl: (fileId, seconds) =>
      asCaller('temporaryUrl', (sql) => sql`SELECT ub.temporary_url(${given(fileId)}, ${given(seconds)}) AS value`),
    publicPath: (fileId) =>
      asCaller('publicPath', (sql) => sql`SELECT ub.public_path(${given(fileId)}) AS value`),
    thumbnailPath: (fileId) =>
      asCaller('thumbnailPath', (sql) => sql`SELECT ub.thumbnail_path(${given(fileId)}) AS value`),
    publicUrl: (fileId) =>
      asCaller('publicUrl', (sql) => sql`SELECT ub.public_url(${given(fileId)}) AS value`),
    thumbnailUrl: (fileId) =>
      asCaller('thumbnailUrl', (sql) => sql`SELECT ub.thumbnail_url(${given(fileId)}) AS value`),
    userLocale: (userId) =>
      asCaller('userLocale', (sql) => sql`SELECT ub.user_locale(${given(userId)}) AS value`),
    sendEmail: (recipient, subject, body, html) =>
      asCaller('sendEmail', (sql) => sql`SELECT ub.send_email(${given(recipient)}, ${given(subject)}, ${given(body)}, ${given(html)}) AS value`),
    sendEmailToUser: (userId, subject, body, html) =>
      asCaller('sendEmailToUser', (sql) => sql`SELECT ub.send_email_to_user(${given(userId)}, ${given(subject)}, ${given(body)}, ${given(html)}) AS value`),
    sendTemplate: async (recipient, template, values = {}, locale) => {
      checkTemplate('sendTemplate', template, values);
      return asCaller('sendTemplate', (sql) => sql`SELECT ub.send_template(${given(recipient)}, ${template}, ${json(sql, values)}, ${given(locale)}) AS value`);
    },
    sendTemplateToUser: async (userId, template, values = {}) => {
      checkTemplate('sendTemplateToUser', template, values);
      return asCaller('sendTemplateToUser', (sql) => sql`SELECT ub.send_template_to_user(${given(userId)}, ${template}, ${json(sql, values)}) AS value`);
    },
    enqueueJob: (kind, payload = {}, { runAt, uniqueKey, maxAttempts = 5, urgent = false } = {}) =>
      asCaller('enqueueJob', (sql) => sql`
        SELECT ub.enqueue_job(${given(kind)}, ${json(sql, payload)}, ${given(runAt)}, ${given(uniqueKey)}, ${maxAttempts}, ${urgent}) AS value`),
    sendPush: (userId, title, body, url) =>
      asCaller('sendPush', (sql) => sql`SELECT ub.send_push(${given(userId)}, ${given(title)}, ${given(body)}, ${given(url)}) AS value`),
    publish: async (channel, event, payload = {}) => {
      await asCaller('publish', (sql) => sql`SELECT ub.publish(${given(channel)}, ${given(event)}, ${json(sql, payload)})`);
    },
    notifyUser: async (userId, event, payload = {}) => {
      await asCaller('notifyUser', (sql) => sql`SELECT ub.notify_user(${given(userId)}, ${given(event)}, ${json(sql, payload)})`);
    },
    broadcast: async (channel, event, payload = {}) => {
      await asAnyone((sql) => sql`SELECT ub.broadcast(${given(channel)}, ${given(event)}, ${json(sql, payload)})`);
    },
    recheckChannel: async (channel, userId) => {
      await asAnyone((sql) => sql`SELECT ub.recheck_channel(${given(channel)}, ${given(userId)})`);
    },
    rowHistory: async (tableName, rowKey) =>
      (await db.joined('ub.rowHistory()', (sql) => sql<{ entry: string }[]>`
        SELECT json_build_object(
          'id', id, 'createdAt', created_at, 'tableName', table_name, 'rowKey', row_key, 'newRowKey', new_row_key, 'change', change,
          'oldValues', old_values, 'newValues', new_values, 'userId', user_id, 'impersonatedBy', impersonated_by)::text AS entry
        FROM ub.row_history(${given(tableName)}, ${exactJson.write(rowKey)}::text::jsonb)`
      )).map(({ entry }) => exactJson.read(entry) as RowChange),
    scheduleJob: (name, cron, kind, payload = {}) =>
      asSystem((sql) => sql`SELECT ub.schedule_job(${given(name)}, ${given(cron)}, ${given(kind)}, ${json(sql, payload)}) AS value`),
    unscheduleJob: (name) => asSystem((sql) => sql`SELECT ub.unschedule_job(${given(name)}) AS value`),
    grantRole: async (userId, role) => {
      await asSystem((sql) => sql`SELECT ub.grant_role(${given(userId)}, ${given(role)})`);
    },
    revokeRole: async (userId, role) => {
      await asSystem((sql) => sql`SELECT ub.revoke_role(${given(userId)}, ${given(role)})`);
    },
  };
}
