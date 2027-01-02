import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Sql } from '../db.ts';
import { DOCS } from '../docs.ts';
import { checkFnSchema } from '../fn-schema-guard.ts';
import { compareVersions, findScripts, locations, type Script, versionKey } from './scripts.ts';

/** Flyway's default schema for the project's SQL: names without a schema, and the project's history table, are here. */
const DEFAULT_SCHEMA = 'public';
const HISTORY_TABLE = `${DEFAULT_SCHEMA}.flyway_schema_history`;
/** The history table of the framework's SQL (its own Flyway run, before the project's: docs/database/migrations.md). */
const FRAMEWORK_HISTORY_TABLE = 'ub.flyway_schema_history';

/** The framework's SQL: this package's sql/ folder, next to src/ (and dist/ in the npm package). */
export const FRAMEWORK_SQL = fileURLToPath(new URL('../../sql/', import.meta.url));

/** A row of Flyway's history table. */
export interface AppliedMigration {
  version: string | null;
  description: string;
  type: string;
  script: string;
  checksum: number | null;
  success: boolean;
}

/** Thrown when the database does not match the project's `db/` folder. Lists every problem. */
export class DatabaseNotUpToDateError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(
      'Unobase refuses to start: the database is not up to date. ' +
        'Run the migrate step first (locally: unobase migrate). Problems:\n  - ' +
        problems.join('\n  - '),
    );
    this.name = 'DatabaseNotUpToDateError';
    this.problems = problems;
  }
}

/**
 * Startup check: the app never migrates (Flyway runs before it starts, see docs/database/migrations.md), it only verifies,
 * read-only, that the database matches the framework's SQL (the one this server comes with) and the project's `db/`
 * folder, each against its own history table.
 *
 * Fails when a migration is pending or failed, when a repeatable script (function, seed) changed since it was
 * applied, when an applied versioned script was edited or is missing, or when a table exists in `fn`. A deleted
 * repeatable script is not a problem, as for Flyway.
 *
 * @param sql a connection pool using the application's account
 * @param frameworkSql the framework's SQL folder (callbacks, migrations, functions); tests change it
 * @returns the number of applied migrations, the framework's and the project's
 */
export async function verifyDatabase(
  sql: Sql,
  dbLocation: string,
  environment: string,
  frameworkSql: string = FRAMEWORK_SQL,
): Promise<number> {
  let framework: Script[];
  let project: Script[];
  try {
    framework = findScripts([join(frameworkSql, 'migrations'), join(frameworkSql, 'functions')]);
    project = findScripts(locations(dbLocation, environment));
  } catch (e) {
    throw new DatabaseNotUpToDateError([(e as Error).message]);
  }

  const frameworkApplied = await history(sql, FRAMEWORK_HISTORY_TABLE);
  const projectApplied = await history(sql, HISTORY_TABLE);
  const problems = [
    ...compareWithHistory(framework, frameworkApplied).map((p) => `framework SQL, ${p}`),
    ...compareWithHistory(project, projectApplied),
  ];
  if (problems.length > 0) {
    throw new DatabaseNotUpToDateError(problems);
  }

  await checkFnSchema(sql);
  return [...frameworkApplied, ...projectApplied].filter((row) => row.success).length;
}

/**
 * What stops Flyway before it runs anything: the versioned migrations that don't follow the database's history (edited,
 * renamed or deleted after they ran, or new and numbered below one that ran), the framework's and the project's. For
 * `unobase migrate`, which says what to do.
 */
export async function blockedByHistory(
  sql: Sql,
  dbLocation: string,
  environment: string,
  frameworkSql: string = FRAMEWORK_SQL,
): Promise<{ framework: string[]; project: string[] }> {
  const blocked = async (folders: string[], table: string) =>
    differences(findScripts(folders), await history(sql, table)).flatMap(({ problem, blocks }) => (blocks ? [problem] : []));
  const framework = await blocked([join(frameworkSql, 'migrations')], FRAMEWORK_HISTORY_TABLE);
  // Flyway stopped at the framework's: nothing to say of the project's.
  if (framework.length > 0) return { framework, project: [] };
  return { framework, project: await blocked(locations(dbLocation, environment), HISTORY_TABLE) };
}

/**
 * How far a database is, for `unobase pull`: the last of the project's migrations it ran (null: none), and those it ran
 * that aren't in these files, the framework's and the project's: a newer release's, which Flyway ignores.
 */
export async function migratedUpTo(
  sql: Sql,
  dbLocation: string,
  environment: string,
  frameworkSql: string = FRAMEWORK_SQL,
): Promise<{ version: string | null; withoutFile: string[] }> {
  const ran = async (table: string) =>
    (await history(sql, table)).filter(({ version, type, success }) => version !== null && success && type !== 'SCHEMA' && type !== 'BASELINE');
  const without = (folders: string[], rows: readonly AppliedMigration[]) => {
    const files = new Set(findScripts(folders).filter((s) => s.kind === 'versioned').map((s) => versionKey(s.version!)));
    return rows.filter((row) => !files.has(versionKey(row.version!))).map((row) => row.script);
  };
  const framework = await ran(FRAMEWORK_HISTORY_TABLE);
  const project = await ran(HISTORY_TABLE);
  return {
    version: project.map((row) => row.version!).sort(compareVersions).at(-1) ?? null,
    withoutFile: [...without([join(frameworkSql, 'migrations')], framework), ...without(locations(dbLocation, environment), project)],
  };
}

/** The rows of a history table; fails when there is none (never migrated). */
async function history(sql: Sql, table: string): Promise<AppliedMigration[]> {
  try {
    return await sql.unsafe<AppliedMigration[]>(
      `SELECT version, description, type, script, checksum, success FROM ${table} ORDER BY installed_rank`,
    );
  } catch (e) {
    // 42P01: no such table; 3F000: no such schema.
    const code = (e as { code?: string }).code;
    if (code === '42P01' || code === '3F000') {
      throw new DatabaseNotUpToDateError([`${table} does not exist: the database was never migrated`]);
    }
    throw e;
  }
}

/**
 * Compares the local scripts with the history table, with the rules Flyway's `validate` applies by default
 * (docs/database/migrations.md#startup-check). Returns one message per problem, naming the script.
 */
export const compareWithHistory = (scripts: readonly Script[], applied: readonly AppliedMigration[]): string[] =>
  differences(scripts, applied).map(({ problem }) => problem);

/** Each problem, and whether it stops Flyway: the others are what its next run applies. */
function differences(
  scripts: readonly Script[],
  applied: readonly AppliedMigration[],
): { problem: string; blocks: boolean }[] {
  const problems: { problem: string; blocks: boolean }[] = [];
  const blocks = (problem: string) => problems.push({ problem, blocks: true });
  const pending = (problem: string) => problems.push({ problem, blocks: false });

  for (const row of applied) {
    if (!row.success) {
      blocks(`${row.script}: failed migration (fix it, then run the migrate step again)`);
    }
  }

  // Versioned scripts: identified by version.
  const versioned = scripts.filter((s) => s.kind === 'versioned');
  const local = new Map<string, Script>();
  for (const script of versioned) {
    const key = versionKey(script.version!);
    const other = local.get(key);
    if (other) {
      blocks(`${script.script}: more than one migration with version ${script.version} (also ${other.script})`);
    }
    local.set(key, script);
  }

  const appliedVersions = new Map<string, AppliedMigration>();
  for (const row of applied) {
    // SCHEMA is Flyway's own "created the schema" entry; BASELINE marks the versions up to its own as applied.
    if (row.version !== null && row.success && row.type !== 'SCHEMA') {
      appliedVersions.set(versionKey(row.version), row);
    }
  }

  const latestApplied = [...appliedVersions.values()].map((row) => row.version!).sort(compareVersions).at(-1);

  // A database Flyway took over (`flyway baseline`): it never runs the versions up to the baseline's, nor checks them.
  const baseline = applied.find((row) => row.type === 'BASELINE' && row.success)?.version;

  for (const script of versioned) {
    if (baseline && compareVersions(script.version!, baseline) <= 0) {
      continue;
    }
    const row = appliedVersions.get(versionKey(script.version!));
    if (!row && latestApplied !== undefined && compareVersions(script.version!, latestApplied) < 0) {
      blocks(`${script.script}: pending migration, but V${latestApplied} ran before it: give it the next number`);
    } else if (!row) {
      pending(`${script.script}: pending migration (not applied yet)`);
    } else if (row.checksum !== script.checksum) {
      blocks(
        `${script.script}: changed after it was applied (checksum ${row.checksum} in the database, ` +
          `${script.checksum} locally). Applied migrations must not be edited: add a new one instead`,
      );
    } else if (row.description !== script.description) {
      blocks(`${script.script}: description changed after it was applied (was '${row.description}')`);
    }
  }

  // Applied versions with no local script. Versions above every local one are "future" migrations, which Flyway
  // ignores by default (applied by a newer release of the app, during a rolling deploy).
  const latestLocal = versioned
    .map((s) => s.version!)
    .sort(compareVersions)
    .at(-1);
  for (const [key, row] of appliedVersions) {
    if (row.type === 'BASELINE' || local.has(key)) {
      continue;
    }
    if (latestLocal !== undefined && compareVersions(row.version!, latestLocal) <= 0) {
      blocks(`${row.script}: applied to the database but not found locally: put the file back`);
    }
  }

  // Repeatable scripts: identified by description; the last successful run counts.
  const lastRun = new Map<string, AppliedMigration>();
  for (const row of applied) {
    if (row.version === null && row.success && row.type !== 'SCHEMA') {
      lastRun.set(row.description, row);
    }
  }
  // A repeatable deleted locally is not a problem, as for Flyway (repeatable:missing): its object stays in the database
  // until a migration drops it (docs/database/database-structure.md).
  for (const script of scripts.filter((s) => s.kind === 'repeatable')) {
    const row = lastRun.get(script.description);
    if (!row) {
      pending(`${script.script}: pending (not applied yet)`);
    } else if (row.checksum !== script.checksum) {
      pending(`${script.script}: changed since it was applied`);
    }
  }
  return problems;
}

/** `CREATE [OR REPLACE] FUNCTION|PROCEDURE [schema.]name (`: the name, quoted or not. */
const CREATE_FUNCTION = /CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s+((?:"[^"]+"|\w+)(?:\s*\.\s*(?:"[^"]+"|\w+))?)\s*\(/gi;

/** An identifier as PostgreSQL stores it: a quoted one as written, another in lower case. */
function identifier(part: string): string {
  return part.startsWith('"') ? part.slice(1, -1) : part.toLowerCase();
}

/** A function's name as SQL writes it, as `schema.name`: an unqualified one is in Flyway's default schema (public). */
function qualifiedName(written: string): string {
  const parts = written.split(/\s*\.\s*/);
  const [schema, name] = parts.length === 2 ? parts : [DEFAULT_SCHEMA, parts[0]!];
  return `${identifier(schema!)}.${identifier(name!)}`;
}

/**
 * The functions (and procedures) a SQL file creates, as `schema.name`: an unqualified name is in Flyway's default
 * schema (public). By name only, not arguments; a text search, so one in a comment counts too.
 */
export function createdFunctions(sql: string): string[] {
  return [...new Set([...sql.matchAll(CREATE_FUNCTION)].map((match) => qualifiedName(match[1]!)))];
}

/**
 * A string or a quoted name; a `$$…$$` string, which may hold code; or a comment: `-- …`, or a block, which may hold
 * another. A string isn't matched by a loop of alternatives, which overflows on one of some megabytes (a seed's).
 */
const STRING_OR_COMMENT =
  /(E'[^'\\]*(?:(?:''|\\.)[^'\\]*)*'|'[^']*'|"[^"]*")|(\$\w*\$)(.*?)\2|--[^\n]*|\/\*(?:\/\*.*?\*\/|.)*?\*\//gis;

/** SQL without its comments, as PostgreSQL reads it: in a string (`'image/*'`), a comment mark is text. */
function withoutComments(sql: string): string {
  return sql.replace(STRING_OR_COMMENT, (_, string?: string, quote?: string, body?: string) =>
    quote === undefined ? (string ?? ' ') : quote + withoutComments(body!) + quote,
  );
}

/**
 * `COMMENT ON FUNCTION [schema.]name … ;`: the name, and the rest up to its `;`, not one in a string (`E'…'`, `'…'`,
 * `$$…$$`).
 */
const COMMENT_ON_FUNCTION =
  /COMMENT\s+ON\s+(?:FUNCTION|ROUTINE)\s+((?:"[^"]+"|\w+)(?:\s*\.\s*(?:"[^"]+"|\w+))?)((?:E'(?:[^'\\]|''|\\.)*'|'(?:[^']|'')*'|\$(\w*)\$.*?\$\3\$|[^;'$])*)/gis;

/**
 * The functions a SQL file opens to visitors, as `schema.name`: those whose comment says `@public`. By name only. One
 * commented out says nothing.
 */
export function publicFunctions(sql: string): string[] {
  const comments = [...withoutComments(sql).matchAll(COMMENT_ON_FUNCTION)].filter((match) => /@public\b/.test(match[2]!));
  return [...new Set(comments.map((match) => qualifiedName(match[1]!)))];
}

/**
 * The project's functions in the database that no SQL file creates anymore (its file deleted, the function never
 * dropped: docs/database/database-structure.md, "Removing a function"), in fn (exposed) and ub (the project's hooks),
 * not an extension's. Not in public nor another schema: another app's functions may be there, not ours to drop. Compared by name with the framework's and the project's files (migrations, functions, seeds).
 *
 * @param sql a connection pool (pg_proc is readable by any account)
 * @returns `schema.name` of each, sorted
 */
export async function functionsWithoutFile(
  sql: Sql,
  dbLocation: string,
  environment: string,
  frameworkSql: string = FRAMEWORK_SQL,
): Promise<string[]> {
  const scripts = [
    ...findScripts([join(frameworkSql, 'migrations'), join(frameworkSql, 'functions')]),
    ...findScripts(locations(dbLocation, environment)),
  ];
  const created = new Set(scripts.flatMap((script) => createdFunctions(readFileSync(script.path, 'utf8'))));
  const rows = await sql<{ name: string }[]>`
    SELECT DISTINCT n.nspname || '.' || p.proname AS name
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('fn', 'ub')
      AND p.prokind IN ('f', 'p')
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
      )
    ORDER BY 1`;
  return rows.map((row) => row.name).filter((name) => !created.has(name));
}

/**
 * The functions of fn visitors can still call, though no SQL file says `@public` of them anymore: PostgreSQL keeps a
 * function's comment that is only deleted from its file, or commented out (docs/get-started/backend.md, "Who may call").
 * Compared by name with the project's files. One that no file creates is functionsWithoutFile's to report.
 *
 * @param sql a connection pool (the catalogs are readable by any account)
 * @returns `fn.name` of each, sorted
 */
export async function stillPublicFunctions(sql: Sql, dbLocation: string, environment: string): Promise<string[]> {
  const files = findScripts(locations(dbLocation, environment)).map((script) => readFileSync(script.path, 'utf8'));
  const created = new Set(files.flatMap(createdFunctions));
  const open = new Set(files.flatMap(publicFunctions));
  // The hint as the rpc feature reads it: alone on its line.
  const rows = await sql<{ name: string }[]>`
    SELECT DISTINCT n.nspname || '.' || p.proname AS name
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'fn' AND p.prokind = 'f' AND obj_description(p.oid, 'pg_proc') ~ '(^|\\n)@public[ \\t]*(\\r?\\n|$)'
    ORDER BY 1`;
  return rows.map((row) => row.name).filter((name) => created.has(name) && !open.has(name));
}

/** The tables or views requests have rights on (afterMigrate.sql), but an extension's: `c` in pg_class, `n` its schema. */
const reachedByRequests = (sql: Sql, kind: 'tables' | 'views' = 'tables') => sql`
  c.relkind IN ${kind === 'tables' ? sql`('r', 'p')` : sql`('v')`}
    AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'
    AND has_schema_privilege('ub_caller', n.oid, 'USAGE')
    AND has_table_privilege('ub_caller', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
    AND NOT EXISTS (
      SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'
    )`;

/**
 * The tables requests have rights on (afterMigrate.sql) without row-level security: a function that forgets its WHERE
 * answers everyone's rows (docs/database/database-structure.md, "Policies"). Partitions too: read by their own name, their
 * parent's policies don't apply. Not an extension's.
 *
 * @param sql a connection pool (the catalogs are readable by any account)
 * @returns `schema.name` of each as SQL writes it (`public."Invoices"`), sorted
 */
export async function tablesWithoutRowSecurity(sql: Sql): Promise<string[]> {
  const rows = await sql<{ name: string }[]>`
    SELECT format('%I.%I', n.nspname, c.relname) AS name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE ${reachedByRequests(sql)} AND NOT c.relrowsecurity
    ORDER BY n.nspname, c.relname`;
  return rows.map((row) => row.name);
}

/**
 * The views requests have rights on that read their tables as their owner, whom the policies don't stop: a function that
 * forgets its WHERE answers everyone's rows, though the table is protected (docs/database/database-structure.md, "Views").
 * Not one written with `security_invoker = false`: it says so on purpose. Nor a view over such a view: PostgreSQL reads a
 * table as the view that names it says, so only that one is to change. Materialized views have neither the option nor
 * policies: nothing to write in them.
 *
 * @param sql a connection pool (the catalogs are readable by any account)
 * @returns `schema.view (its tables with policies)` of each as SQL writes it, sorted
 */
export async function viewsPastPolicies(sql: Sql): Promise<string[]> {
  const rows = await sql<{ name: string }[]>`
    SELECT format('%I.%I (%s)', n.nspname, c.relname, string_agg(DISTINCT format('%I.%I', tn.nspname, t.relname), ', ')) AS name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_roles owner ON owner.oid = c.relowner
    -- The tables its query names: its rule's dependencies.
    JOIN pg_rewrite r ON r.ev_class = c.oid AND r.ev_type = '1'
    JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = r.oid AND d.refclassid = 'pg_class'::regclass
    JOIN pg_class t ON t.oid = d.refobjid AND t.relkind IN ('r', 'p') AND t.relrowsecurity
    JOIN pg_namespace tn ON tn.oid = t.relnamespace
    WHERE ${reachedByRequests(sql, 'views')}
      AND NOT EXISTS (SELECT 1 FROM pg_options_to_table(c.reloptions) o WHERE o.option_name = 'security_invoker')
      -- Whom the policies don't stop, as PostgreSQL decides it.
      AND (owner.rolsuper OR owner.rolbypassrls OR (NOT t.relforcerowsecurity AND pg_has_role(owner.oid, t.relowner, 'USAGE')))
    GROUP BY n.nspname, c.relname
    ORDER BY n.nspname, c.relname`;
  return rows.map((row) => row.name);
}

/**
 * The `timestamp` columns of the tables requests have rights on: they keep a date and time without its time zone, whichever
 * it came with (docs/database/dates.md). Those of a domain and of an array too. Not next to a `time_zone` column, which keeps
 * it. A partition has its parent's.
 *
 * @param sql a connection pool (the catalogs are readable by any account)
 * @returns `schema.table.column` of each as SQL writes it, in the tables' order
 */
export async function columnsWithoutTimeZone(sql: Sql): Promise<string[]> {
  const rows = await sql<{ name: string }[]>`
    -- Domains and arrays can alternate, e.g. an array of a domain over timestamp[].
    WITH RECURSIVE timestamps(oid) AS (
      SELECT 'timestamp'::regtype::oid
      UNION
      SELECT t.oid
      FROM pg_type t
      JOIN timestamps s ON t.typbasetype = s.oid OR (t.typcategory = 'A' AND t.typelem = s.oid)
    )
    SELECT format('%I.%I.%I', n.nspname, c.relname, a.attname) AS name
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN timestamps s ON s.oid = a.atttypid
    WHERE ${reachedByRequests(sql)} AND NOT c.relispartition
      AND a.attnum > 0 AND NOT a.attisdropped
      AND NOT EXISTS (
        SELECT 1 FROM pg_attribute z WHERE z.attrelid = c.oid AND z.attnum > 0 AND NOT z.attisdropped AND z.attname ~* 'time_?zone$'
      )
    ORDER BY n.nspname, c.relname, a.attnum`;
  return rows.map((row) => row.name);
}

/** The project's hooks, in ub, with the arguments the framework calls each with (docs/database/migrations.md, "The framework's SQL"). */
const HOOK_ARGUMENTS: Readonly<Record<string, string>> = {
  auth_email: 'kind text, link text, details jsonb',
  may_sign_up: 'email text',
};
/** Those of a SQL job handler, ub.job_<kind>. */
const JOB_ARGUMENTS = 'payload jsonb';

/**
 * The functions that nothing calls as they are, a sentence for each: a hook of the framework outside ub, or in ub with
 * other arguments than the framework's, and a function whose comment has a hint of the API (@public, @method…) outside
 * fn. job_<kind>(jsonb) in fn may well be the API's own.
 *
 * @param sql a connection pool (the catalogs are readable by any account)
 */
export async function uncalledFunctions(sql: Sql): Promise<string[]> {
  const names = Object.keys(HOOK_ARGUMENTS);
  const rows = await sql<{ schema: string; name: string; hook: boolean; hint: string | null }[]>`
    SELECT DISTINCT * FROM (
      SELECT n.nspname AS schema, p.proname AS name,
             p.proname IN ${sql(names)}
               OR (p.proname ~ '^job_.' AND n.nspname <> 'fn' AND oidvectortypes(p.proargtypes) = 'jsonb') AS hook,
             (regexp_match(obj_description(p.oid, 'pg_proc'), '(?:^|\\n)(@(?:public|method|max-body-size-kb|rate-limit))(?:\\s|$)'))[1] AS hint
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname <> 'ub' AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND p.prokind = 'f'
        AND NOT EXISTS (
          SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
        )
    ) f
    WHERE hook OR (hint IS NOT NULL AND schema <> 'fn')
    ORDER BY schema, name`;
  const hooks = await sql<{ name: string; types: string }[]>`
    SELECT p.proname AS name, oidvectortypes(p.proargtypes) AS types
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'ub' AND p.prokind = 'f' AND (p.proname IN ${sql(names)} OR p.proname ~ '^job_.')
    ORDER BY 1, 2`;
  const docs = `(${DOCS}/database/database-structure.md#the-rule)`;
  const misplaced = rows.map(({ schema, name, hook, hint }) =>
    hook
      ? `${schema}.${name}: the framework calls this hook only in ub: create it as ub.${name} ${docs}`
      : `${schema}.${name}: its comment has ${hint}, but it is not exposed: only functions of fn are at /api/rpc, create it as fn.${name} ${docs}`,
  );
  const others = hooks.flatMap(({ name, types }) => {
    const right = HOOK_ARGUMENTS[name] ?? JOB_ARGUMENTS;
    // Their types only: 'kind text, details jsonb' is (text, jsonb). With the right one there too, the hook is called.
    const rightTypes = right.replace(/\w+ (\w+)/g, '$1');
    if (hooks.some((hook) => hook.name === name && hook.types === rightTypes)) return [];
    return [`ub.${name}(${types}): the framework calls this hook with other arguments: create it as ub.${name}(${right}) ${docs}`];
  });
  return [...misplaced, ...others];
}
