/**
 * `unobase pull --env production`: this machine's database becomes a copy of an environment's, without its personal data
 * (docs/deploy/copy-production.md).
 *
 * What takes the personal data's place is in the query that reads each table: the environment's server writes the new
 * values, and never sends the real ones. The copy is made in a database of its own, which takes the place of this
 * machine's once it is whole: when something fails, nothing has changed.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';

import type { Sql } from '@unobase/core';
import { DOCS } from '@unobase/core/settings';
import { stringify } from 'yaml';

import { CliError, inFolder, type Project } from './project.ts';
import { checkDatabase, connect, frameworkSql, migrate, migrateUpTo, migrationSettings, warn } from './tasks.ts';

const GUIDE = `${DOCS}/deploy/copy-production.md`;

/** What reading an environment's database needs: the account may be one that only reads. */
const SOURCE_KEYS = ['db.host', 'db.port', 'db.name', 'db.ssl', 'db.migration-user', 'db.migration-password'];

/**
 * The framework's tables that are copied, and what takes the place of their personal data. No other is: they hold secrets
 * (passwords, sessions, tokens), what would act on the real users (jobs, push subscriptions), or what they wrote (events,
 * the audit log).
 */
const FROM_THE_FRAMEWORK: Readonly<Record<string, { replaced: Record<string, string>; asTheyAre: string[] }>> = {
  'ub.users': {
    replaced: {
      name: "'User ' || left(id::text, 8)",
      email: "id || '@example.com'",
      image: 'null',
      ban_reason: 'null',
      // Its secret isn't copied.
      two_factor_enabled: 'false',
    },
    asTheyAre: ['id', 'email_verified', 'created_at', 'updated_at', 'role', 'banned', 'ban_expires', 'locale'],
  },
  'ub.files': {
    replaced: {
      name: `'file-' || left(id::text, 8) || coalesce(substring(name from '\\.[A-Za-z0-9]{1,8}$'), '')`,
      // No storage of this name: a file deleted here is never deleted there.
      store: "'not copied'",
    },
    asTheyAre: [
      'id', 'owner_id', 'path', 'size', 'content_type', 'public', 'created_at', 'bucket', 'expires_at', 'thumbnail_path', 'thumbnail_size',
    ],
  },
};

/** A number or a date that is personal, by its name: the others are copied without a word. */
const PERSONAL = /birth|^dob$|phone|mobile|^fax|ssn|passport|salary|income|latitude|longitude|^lat$|^lng$|^lon$/i;
const NOT_PERSONAL = /_(at|id|count)$/i;

interface Table {
  /** `public.customers`, as unobase.yaml names it. */
  name: string;
  /** The same, as SQL writes it. */
  sql: string;
  partitioned: boolean;
  /** Its columns, each with the SQL whose value is copied. */
  columns: Map<string, string>;
}

interface Plan {
  tables: Table[];
  empty: { name: string; sql: string }[];
  sequences: string[];
  /** The last of the project's migrations it ran. */
  version: string | null;
  /** For the question: `public.customers (name, phone)`. */
  replaced: string[];
  asTheyAre: string[];
  notThere: string[];
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

export async function pull(project: Project, environment: string | undefined): Promise<void> {
  if (!environment) {
    throw new CliError('Usage: unobase pull --env <name>: the environment whose database is copied to this machine, e.g. --env production');
  }
  if (environment === 'local') throw new CliError('local is this machine: unobase pull copies another environment\'s database to it, e.g. --env production');
  const source = migrationSettings(project, environment, SOURCE_KEYS);
  await checkDatabase(project.env, project, 'local');
  for (const warning of await checkDatabase(source, project, environment)) warn(warning);

  const from = await connect(source);
  try {
    const plan = await reading(from, async (sql) => {
      await refuseTheSame(sql, project, environment);
      return makePlan(sql, project, environment);
    });
    if (!(await agreed(question(plan, project, environment, source)))) throw new CliError('Nothing was changed.');
    await copyOver(from, plan, project);
  } finally {
    await from.end();
  }
  console.log(
    `\nThis machine's database is now a copy of ${environment}'s. Nobody's password was copied: log in as a seed's user, or as ` +
      `one of them with "forgot password" (${GUIDE}#logging-in).`,
  );
}

/** Reads the environment's database in one transaction, which can't write: every table as it was at the same moment. */
const reading = <T>(from: Sql, work: (sql: Sql) => Promise<T>): Promise<T> =>
  from.begin('ISOLATION LEVEL REPEATABLE READ READ ONLY', async (sql) => {
    // A policy that would hide rows is an error, not a copy with less in it.
    await sql`SET LOCAL row_security = off`;
    await sql`SET LOCAL DateStyle = 'ISO'`;
    // As long as it takes.
    await sql`
      SELECT set_config(name, '0', true) FROM pg_settings
      WHERE name IN ('statement_timeout', 'transaction_timeout', 'idle_in_transaction_session_timeout')`;
    return work(sql as unknown as Sql);
  }) as Promise<T>;

/** By a lock, not by the addresses: a tunnel gives the same database another one. */
async function refuseTheSame(sql: Sql, project: Project, environment: string): Promise<void> {
  const key = randomInt(2 ** 47);
  await sql`SELECT pg_advisory_xact_lock(${key}::bigint)`;
  const local = await connect(project.env);
  try {
    const [row] = await local<{ free: boolean }[]>`SELECT pg_try_advisory_xact_lock(${key}::bigint) AS free`;
    if (!row!.free) throw new CliError(`${environment} and local are the same database: nothing to copy, and it would be replaced`);
  } finally {
    await local.end();
  }
}

/** The framework's tables: those its migrations create. A plugin's, in the same schema, are the project's. */
function frameworkTables(): Set<string> {
  const folder = join(frameworkSql(), 'migrations');
  const sql = readdirSync(folder).map((file) => readFileSync(join(folder, file), 'utf8')).join('\n');
  const created = sql.matchAll(/create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?"?ub"?\."?(\w+)"?/gi);
  return new Set(['ub.flyway_schema_history', ...[...created].map((match) => `ub.${match[1]}`)]);
}

interface Column {
  schema: string;
  table: string;
  column: string;
  partitioned: boolean;
  required: boolean;
  /** pg_type's category of its values, those of an array's too: S for text, N for numbers… */
  category: string;
  array: boolean;
  type: string;
  /** Its own checks, as SQL. */
  checks: string[];
  /** Whether it is alone the table's key. */
  key: boolean;
}

/** The project's tables, with their columns: those of the account that owns `ub.users`. Not an extension's, nor a partition. */
const columnsOf = (sql: Sql) => sql<Column[]>`
  SELECT n.nspname AS schema, c.relname AS "table", a.attname AS "column", c.relkind = 'p' AS partitioned,
         a.attnotnull AS required, v.typcategory AS category, b.typcategory = 'A' AS "array",
         coalesce(nullif(v.typbasetype, 0), v.oid)::regtype::text AS type,
         ARRAY(SELECT pg_get_constraintdef(k.oid) FROM pg_constraint k
               WHERE k.conrelid = c.oid AND k.contype = 'c' AND k.convalidated AND k.conkey = ARRAY[a.attnum]) AS checks,
         EXISTS (SELECT 1 FROM pg_index i
                 WHERE i.indrelid = c.oid AND i.indisprimary AND i.indnkeyatts = 1 AND i.indkey[0] = a.attnum) AS key
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
  JOIN pg_type t ON t.oid = a.atttypid
  JOIN pg_type b ON b.oid = coalesce(nullif(t.typbasetype, 0), t.oid)
  JOIN pg_type v ON v.oid = CASE WHEN b.typcategory = 'A' THEN b.typelem ELSE b.oid END
  WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND c.relname <> 'flyway_schema_history'
    AND c.relowner = (SELECT u.relowner FROM pg_class u WHERE u.oid = to_regclass('ub.users'))
    AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
  ORDER BY n.nspname, c.relname, a.attnum`;

/** `CHECK (status IN ('new', 'regular'))`, as PostgreSQL writes it: a closed list of values. */
const CLOSED_LIST = /^CHECK \(\(\(?[^"() ]+\)?(::text)? = ANY \(\(?ARRAY\[[^\]]*\]\)?(::text\[\])?\)\)\)$/;

/** Whether a column can hold anything: a text, a document… but not a number, a date, a yes or no, an id, one of a list. */
function mayBePersonal({ column, category, type, checks }: Column): boolean {
  if ('ND'.includes(category)) return PERSONAL.test(column) && !NOT_PERSONAL.test(column);
  return !'BTER'.includes(category) && type !== 'uuid' && !checks.some((check) => CLOSED_LIST.test(check));
}

/** What to put in place of a column nobody said anything about: it replaces it, whatever it is. */
function proposal({ column, category, array, type, required }: Column, id: string): string {
  if (!required) return 'null';
  if (array || type === 'json' || type === 'jsonb') return "'{}'";
  if (category === 'N') return '0';
  if (category === 'D') return "'2000-01-01'";
  if (category !== 'S') return 'null';
  return /mail/i.test(column) ? `'user-' || ${id} || '@example.com'` : `'${column.replaceAll("'", "''")} ' || ${id}`;
}

/** What is copied, and how; refused while a column that may be personal isn't said. */
async function makePlan(sql: Sql, project: Project, environment: string): Promise<Plan> {
  const [there] = await sql<{ made: boolean }[]>`
    SELECT to_regclass('ub.users') IS NOT NULL AND to_regclass('public.flyway_schema_history') IS NOT NULL AS made`;
  if (!there!.made) throw new CliError(`${environment}'s database has no Unobase tables yet: UB_ENV=${environment} unobase migrate makes them`);
  const version = await followed(sql, project, environment);

  const file = inFolder(project, project.config.file);
  const { replace, empty } = project.config.pull ?? { replace: {}, empty: [] };
  const framework = frameworkTables();
  const columns = (await columnsOf(sql)).filter(({ schema, table }) => {
    const name = `${schema}.${table}`;
    return !framework.has(name) || FROM_THE_FRAMEWORK[name];
  });

  const plan: Plan = { tables: [], empty: [], sequences: [], version, replaced: [], asTheyAre: [], notThere: [] };
  const missing: Record<string, Record<string, string>> = {};
  const byTable = Map.groupBy(columns, ({ schema, table }) => `${schema}.${table}`);
  for (const [name, its] of byTable) {
    const { schema, table, partitioned } = its[0]!;
    const target = { name, sql: `${quote(schema)}.${quote(table)}` };
    if (empty.includes(name)) {
      plan.empty.push(target);
      continue;
    }
    const ours = FROM_THE_FRAMEWORK[name];
    // Its key, unless it may be personal too: then the row's number.
    const key = its.find((column) => column.key && !mayBePersonal(column));
    const id = key ? (/^[a-z_][a-z0-9_]*$/.test(key.column) ? key.column : quote(key.column)) : 'row_number() OVER ()';
    const values = new Map<string, string>();
    const replaced: string[] = [];
    const asTheyAre: string[] = [];
    for (const column of its) {
      const said = replace[name]?.[column.column]?.trim();
      const fixed = ours?.replaced[column.column];
      if (fixed !== undefined && said !== undefined) {
        throw new CliError(`${name}.${column.column}: Unobase replaces it itself: remove it from pull.replace in ${file}`);
      }
      const value = fixed ?? said;
      if (value === undefined) {
        if (!ours?.asTheyAre.includes(column.column) && mayBePersonal(column)) {
          (missing[name] ??= {})[column.column] = proposal(column, id);
        }
        asTheyAre.push(column.column);
        values.set(column.column, quote(column.column));
      } else if (value === column.column) {
        asTheyAre.push(column.column);
        values.set(column.column, quote(column.column));
      } else {
        replaced.push(column.column);
        // On its own line: a comment at its end stays one.
        values.set(column.column, `(${value}\n)`);
      }
    }
    plan.tables.push({ ...target, partitioned, columns: values });
    if (replaced.length > 0) plan.replaced.push(`${name} (${replaced.join(', ')})`);
    if (asTheyAre.length > 0) plan.asTheyAre.push(`${name} (${asTheyAre.join(', ')})`);
  }
  if (Object.keys(missing).length > 0) {
    throw new CliError(
      `these columns may hold personal data: say what takes their place, in ${file}. These lines replace them all: change them as you ` +
        `want. It is SQL, so a text is in single quotes; a column's own name (title: title) copies it as it is (${GUIDE}).\n\n` +
        stringify({ pull: { replace: missing } }, { schema: 'failsafe', lineWidth: 0 }).trimEnd(),
    );
  }

  for (const [name, said] of Object.entries(replace)) {
    const its = byTable.get(name);
    if (!its) plan.notThere.push(name);
    else for (const column of Object.keys(said)) if (!its.some((one) => one.column === column)) plan.notThere.push(`${name}.${column}`);
  }
  plan.notThere.push(...empty.filter((name) => !byTable.has(name)));

  // A mistake in the SQL, or an account that can't read them all: said now, not once the first tables are copied.
  for (const table of plan.tables) await said(table.name, () => sql.unsafe(`${rowsOf(table)} LIMIT 0`));

  const sequences = await sql<{ name: string; owner: string | null }[]>`
    SELECT format('%I.%I', n.nspname, s.relname) AS name, format('%s.%s', tn.nspname, t.relname) AS owner
    FROM pg_class s
    JOIN pg_namespace n ON n.oid = s.relnamespace
    LEFT JOIN pg_depend d ON d.classid = 'pg_class'::regclass AND d.objid = s.oid AND d.deptype IN ('a', 'i') AND d.refclassid = 'pg_class'::regclass
    LEFT JOIN pg_class t ON t.oid = d.refobjid
    LEFT JOIN pg_namespace tn ON tn.oid = t.relnamespace
    WHERE s.relkind = 'S' AND s.relowner = (SELECT u.relowner FROM pg_class u WHERE u.oid = to_regclass('ub.users'))
    ORDER BY 1`;
  plan.sequences = sequences.filter(({ owner }) => owner === null || !framework.has(owner)).map(({ name }) => name);
  return plan;
}

/** A table's rows, with the new values. */
const rowsOf = ({ sql, partitioned, columns }: Table) => `SELECT ${[...columns.values()].join(', ')} FROM ${partitioned ? '' : 'ONLY '}${sql}`;

/** The last migration it ran; refused when it didn't run these files: its tables aren't those they make. */
async function followed(sql: Sql, project: Project, environment: string): Promise<string | null> {
  const { blockedByHistory, migratedUpTo } = await import('@unobase/core/internal');
  const { version, withoutFile } = await migratedUpTo(sql, project.db, environment, frameworkSql());
  if (withoutFile.length > 0) {
    throw new CliError(
      `${environment} ran migrations that aren't in these files: ${withoutFile.join(', ')}. Get its version of the project first ` +
        '(git pull, and its version of Unobase), then run this again.',
    );
  }
  const { framework, project: own } = await blockedByHistory(sql, project.db, environment, frameworkSql());
  const blocked = [...framework, ...own];
  if (blocked.length > 0) throw new CliError(`the migrations don't follow what ${environment}'s database ran:\n  ${blocked.join('\n  ')}`);
  return version;
}

/** What it will do, before it does. */
function question(plan: Plan, project: Project, environment: string, source: Record<string, string>): string {
  const at = (settings: Record<string, string>) => `${settings['db.name']} at ${settings['db.host']}:${settings['db.port']}`;
  const lines: [string, string][] = [
    ['Read only', `${at(source)} (${environment})`],
    ['Replaced', `${at(project.env)} (this machine): everything in it is deleted`],
    ['New values', plan.replaced.join(', ')],
    ['Copied as it is', plan.asTheyAre.join(', ')],
    ['Left empty', [...plan.empty.map(({ name }) => name), 'passwords, sessions, jobs and all that Unobase keeps besides users and files'].join(', ')],
    [`Not in ${environment}`, plan.notThere.length > 0 ? `${plan.notThere.join(', ')}: a mistake in pull, or a migration it hasn't run yet` : ''],
  ];
  const width = Math.max(...lines.map(([what]) => what.length));
  return [
    `A copy of ${environment}'s database on this machine. Check the columns copied as they are for personal data.`,
    ...lines.filter(([, value]) => value).map(([what, value]) => `  ${what.padEnd(width)}  ${value}`),
    'Type yes to go on: ',
  ].join('\n');
}

/** Asks, and reads one line: none (no terminal) is a no. */
async function agreed(text: string): Promise<boolean> {
  process.stdout.write(text);
  const input = createInterface({ input: process.stdin });
  const answer = await new Promise<string>((resolve) => {
    input.once('line', resolve);
    input.once('close', () => resolve(''));
  });
  input.close();
  if (!process.stdin.isTTY) process.stdout.write('\n');
  return answer.trim().toLowerCase() === 'yes';
}

/** The copy, in a database next to this machine's, which then takes its name. */
async function copyOver(from: Sql, plan: Plan, project: Project): Promise<void> {
  const name = project.env['db.name']!;
  // Never reuse a name or drop a database left by another run.
  const temporary = `unobase_pull_${randomUUID().replaceAll('-', '')}`;
  const previous = `${temporary}_previous`;
  const copy: Project = { ...project, env: { ...project.env, 'db.name': temporary } };
  const server = await connect({ ...project.env, 'db.name': 'postgres' });
  try {
    await server.unsafe(`CREATE DATABASE ${quote(temporary)}`);
    try {
      console.log(`Making ${plan.version === null ? 'the tables' : `the tables, as of V${plan.version}`}…`);
      await migrateUpTo(copy, plan.version);
      await copyRows(from, plan, copy);
      // What isn't there yet: the functions, the seeds, and this branch's migrations, on these rows.
      await migrate(copy, 'local');
      // Both names change together. A connection racing the rename can stop the swap, leaving the original in place.
      await server.begin(async (sql) => {
        await sql`SELECT pg_terminate_backend(pid, 5000) FROM pg_stat_activity WHERE datname = ${name} AND pid <> pg_backend_pid()`;
        await sql.unsafe(`ALTER DATABASE ${quote(name)} RENAME TO ${quote(previous)}`);
        await sql.unsafe(`ALTER DATABASE ${quote(temporary)} RENAME TO ${quote(name)}`);
      });
    } catch (e) {
      await server.unsafe(`DROP DATABASE IF EXISTS ${quote(temporary)} WITH (FORCE)`);
      throw e;
    }
    // The copy is live even if the old database cannot be removed.
    await server.unsafe(`DROP DATABASE ${quote(previous)} WITH (FORCE)`).catch((e: Error) => {
      warn(`The previous local database ${previous} remains: ${e.message}`);
    });
  } finally {
    await server.end();
  }
}

/** Every table's rows, in one transaction on each side. */
async function copyRows(from: Sql, plan: Plan, copy: Project): Promise<void> {
  const to = await connect(copy.env);
  const width = Math.max(...plan.tables.map(({ name }) => name.length));
  try {
    await reading(from, (source) =>
      to.begin(async (sql) => {
        const target = sql as unknown as Sql;
        await target`SET LOCAL DateStyle = 'ISO'`;
        const { tables, empty } = await inBoth(target, plan);
        const all = [...tables, ...empty].map((table) => table.sql);
        // What the migrations put there, and what goes with it.
        if (all.length > 0) await target.unsafe(`TRUNCATE ${all.join(', ')} CASCADE`);
        const putBack = await setAside(target, all);
        for (const table of tables) {
          await said(table.name, async () => {
            const columns = [...table.columns.keys()].map(quote).join(', ');
            // Opened first: an error of the other one goes to whoever reads it, from its first moment.
            const into = await target.unsafe(`COPY ${table.sql} (${columns}) FROM STDIN`).writable();
            try {
              await pipeline(await source.unsafe(`COPY (${rowsOf(table)}) TO STDOUT`).readable(), into);
            } finally {
              // Refused before any row: this side still waits for them.
              into.destroy();
            }
          });
          const [count] = await target.unsafe<{ rows: string }[]>(`SELECT count(*)::text AS rows FROM ${table.sql}`);
          console.log(`  ${table.name.padEnd(width)}  ${Number(count!.rows).toLocaleString('en')}`);
        }
        for (const name of plan.sequences) {
          const [at] = await source.unsafe<{ last: string; called: boolean }[]>(`SELECT last_value::text AS last, is_called AS called FROM ${name}`);
          await target`SELECT setval(to_regclass(${name}), ${at!.last}::bigint, ${at!.called})`;
        }
        await putBack();
      }),
    );
  } finally {
    await to.end();
  }
}

/** The plan's tables and columns that the migrations made; names the others, made by hand on one side. */
async function inBoth(target: Sql, plan: Plan): Promise<Pick<Plan, 'tables' | 'empty'>> {
  const framework = frameworkTables();
  const made = Map.groupBy(await columnsOf(target), ({ schema, table }) => `${schema}.${table}`);
  const byHand: string[] = [];
  const tables = plan.tables.flatMap((table) => {
    const its = made.get(table.name);
    if (!its) {
      byHand.push(table.name);
      return [];
    }
    const columns = new Map([...table.columns].filter(([name]) => {
      const there = its.some(({ column }) => column === name);
      if (!there) byHand.push(`${table.name}.${name}`);
      return there;
    }));
    return [{ ...table, columns }];
  });
  if (byHand.length > 0) warn(`${byHand.join(', ')}: not copied: no migration makes it`);
  const planned = new Set([...plan.tables, ...plan.empty].map(({ name }) => name));
  const others = [...made.keys()].filter((name) => !framework.has(name) && !planned.has(name));
  if (others.length > 0) warn(`${others.join(', ')}: empty: there, it isn't a table of the account that made the others`);
  return { tables, empty: plan.empty.filter(({ name }) => made.has(name)) };
}

/**
 * What would stop the rows, in any order of the tables, or act on each: the foreign keys and the triggers. Returns what
 * puts them back: the keys check every row then, and the materialized views are made again.
 */
async function setAside(target: Sql, tables: string[]): Promise<() => Promise<void>> {
  const keys = await target<{ table: string; key: string; definition: string }[]>`
    SELECT k.conrelid::regclass::text AS "table", k.conname AS key, pg_get_constraintdef(k.oid) AS definition
    FROM pg_constraint k WHERE k.contype = 'f' AND k.conparentid = 0`;
  const triggers = await target<{ table: string; trigger: string; enabled: string }[]>`
    SELECT g.tgrelid::regclass::text AS "table", g.tgname AS trigger, g.tgenabled AS enabled
    FROM pg_trigger g
    WHERE NOT g.tgisinternal AND g.tgparentid = 0 AND g.tgenabled <> 'D' AND g.tgrelid = ANY(${tables}::regclass[])`;
  const views = await target<{ name: string }[]>`
    SELECT c.oid::regclass::text AS name FROM pg_class c WHERE c.relkind = 'm' AND c.relispopulated ORDER BY c.oid`;
  for (const { table, key } of keys) await target.unsafe(`ALTER TABLE ${table} DROP CONSTRAINT ${quote(key)}`);
  for (const { table, trigger } of triggers) await target.unsafe(`ALTER TABLE ${table} DISABLE TRIGGER ${quote(trigger)}`);
  const kinds: Record<string, string> = { O: '', R: 'REPLICA', A: 'ALWAYS' };
  return async () => {
    for (const { table, key, definition } of keys) {
      await said(table, () => target.unsafe(`ALTER TABLE ${table} ADD CONSTRAINT ${quote(key)} ${definition}`));
    }
    for (const { table, trigger, enabled } of triggers) {
      await target.unsafe(`ALTER TABLE ${table} ENABLE ${kinds[enabled]} TRIGGER ${quote(trigger)}`);
    }
    for (const { name } of views) await said(name, () => target.unsafe(`REFRESH MATERIALIZED VIEW ${name}`));
  };
}

/** PostgreSQL's error, with the table it is about. */
async function said(table: string, work: () => PromiseLike<unknown>): Promise<void> {
  try {
    await work();
  } catch (e) {
    const { name, code, message, detail } = e as Error & { code?: string; detail?: string };
    if (name !== 'PostgresError') throw e;
    let hint = '';
    // A key's row that isn't there.
    if (code === '23503') hint = ` ${detail}: that one was left empty, or has new values in pull.`;
    // No such column, or no SQL at all.
    if (code === '42703' || code === '42601') hint = `. In pull.replace, a text is in single quotes: "'text'"`;
    // Not all the rows: a policy is on the way of an account that isn't the owner.
    if (code === '42501' && message.includes('row-level security')) hint = `: read as the tables' owner, or give the account BYPASSRLS (${GUIDE}#an-account-that-only-reads)`;
    throw new CliError(`${table}: ${message}${hint}`);
  }
}
