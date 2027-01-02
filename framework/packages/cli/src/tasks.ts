/**
 * The commands that run things for a project (docs/get-started/cli.md): its Docker Compose services and the migrations.
 */
import { spawnSync, type StdioOptions } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { getCACertificates } from 'node:tls';
import { fileURLToPath } from 'node:url';

import type { Sql } from '@unobase/core';
import {
  DOCS,
  environmentPlace,
  environmentSettings,
  migrationFolders,
  missingSettings,
  placeholders,
  resolvePlaceholders,
} from '@unobase/core/settings';

import { isBackendKey } from './backend-config.ts';
import { checkAddresses, cliError, composeSettings, projectApps } from './config.ts';
import { checkName, checkPorts, createVolume, NoDockerError } from './docker.ts';
import { ENVIRONMENT_NAME, ENVIRONMENTS } from './files.ts';
import { FLYWAY_IMAGE, flywayArchive, installFlyway, progressLine } from './flyway.ts';
import { isFrontendKey } from './frontend-config.ts';
import { CliError, inFolder, localFile, type Project } from './project.ts';

/** The framework's Compose file, part of this package: the services of every project (docs/contributing/development-and-testing.md). */
const FRAMEWORK_COMPOSE = fileURLToPath(new URL('../compose/compose.yaml', import.meta.url));
/** PostgreSQL's image, built: for the projects without one of their own. */
const FRAMEWORK_POSTGRES = fileURLToPath(new URL('../compose/postgres.yaml', import.meta.url));

interface ComposeCommand {
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

/**
 * How the CLI runs Docker Compose for a project: the framework's compose.yaml, then the project's own services on top
 * (unobase/compose.yaml, unobase/compose.override.yaml, when there), then PostgreSQL's image if they don't change it.
 */
function composeCommand(project: Project, frameworkSql: string): ComposeCommand {
  const own = ['compose.yaml', 'compose.override.yaml'].map((f) => join(project.unobase, f)).filter((f) => existsSync(f));
  const written = composeFiles(project, frameworkSql, [FRAMEWORK_COMPOSE, ...own]);
  if (own.length > 0) {
    const { services } = JSON.parse(readConfig(written, '--format', 'json')) as { services: Record<string, { image?: string; build?: object }> };
    if (services['postgres']?.image !== `postgres:${TESTED_POSTGRES}` || services['postgres'].build) return written;
  }
  return composeFiles(project, frameworkSql, [FRAMEWORK_COMPOSE, ...own, FRAMEWORK_POSTGRES]);
}

/**
 * Docker Compose on these files, with unobase/ as the project folder (relative paths are from there), the project's
 * name, its local settings (as variables: no file), Flyway's image, and where its SQL and the framework's are.
 */
function composeFiles(project: Project, frameworkSql: string, files: string[]): ComposeCommand {
  return {
    args: ['compose', '--project-name', project.name, '--project-directory', project.unobase, ...files.flatMap((f) => ['--file', f])],
    // Where Docker runs: unobase/, where the commands run (the paths of `unobase compose`'s arguments).
    cwd: project.unobase,
    env: {
      ...composeSettings(project.config, project.env),
      UB_FLYWAY_IMAGE: FLYWAY_IMAGE,
      UB_FRAMEWORK_SQL: frameworkSql,
      UB_DB_DIR: project.db,
    },
  };
}

/** What a command shows: all it says, or its errors only. */
const shown = (quiet: boolean): StdioOptions => ['inherit', quiet ? 'ignore' : 'inherit', 'inherit'];

/** Runs Docker Compose on the project's services, showing its output: its exit code. */
function runCompose(project: Project, args: string[], quiet = false): number {
  const command = composeCommand(project, frameworkSql());
  const result = spawnSync('docker', [...command.args, ...args], {
    cwd: command.cwd,
    stdio: shown(quiet),
    env: { ...process.env, ...command.env },
  });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
    throw new CliError('docker is not installed, or not on the PATH');
  }
  if (result.error) throw new CliError(`docker: ${result.error.message}`);
  return result.status ?? 1;
}

const compose = (project: Project, ...args: string[]) => {
  const status = runCompose(project, args);
  if (status === 0) return;
  const command = args.find((arg, i) => !arg.startsWith('-') && args[i - 1] !== '--profile');
  throw new CliError(
    `docker compose ${command} failed (exit code ${status}): Docker says why above; a service's log: unobase compose logs <service>`,
  );
};

/** `unobase compose <arguments>`: any Docker Compose command on the project's services (logs, ps, exec...). */
export function composeAny(project: Project, args: string[]): number {
  checkName(project);
  return runCompose(project, args);
}

/**
 * `unobase up`: the project's services (every one without a profile: PostgreSQL, storage, Mailpit), then the
 * migrations, on this machine whatever UB_ENV says. Its apps run on their own: the builder's backend and frontend.
 */
export async function up(project: Project): Promise<void> {
  checkName(project);
  const { services: all } = JSON.parse(composeConfig(project, '--format', 'json')) as {
    services: Record<string, { ports?: { published?: string }[] }>;
  };
  const started = Object.keys(all).filter((name) => !MIGRATE_STEPS.includes(name));
  checkPorts(
    project,
    started.flatMap((name) => all[name]!.ports ?? []).map((port) => Number(port.published)).filter((port) => port > 0),
  );
  createVolume(project);
  compose(project, 'up', '-d', '--wait', ...started);
  await migrate(project, 'local', Object.keys(all));
  console.log(running(project, started));
}

/** Where the services are, for the end of `up`. */
function running(project: Project, started: string[]): string {
  const { env } = project;
  const places = {
    postgres: ['Database', `postgresql://localhost:${env['db.port']}/${env['db.name']}`],
    mailpit: ['Emails', `http://localhost:${env['services.mailpit']}`],
    rustfs: ['S3 console', `http://localhost:${env['services.s3-console']}`],
  };
  const lines = Object.entries(places).flatMap(([name, [what, where]]) =>
    started.includes(name) ? [`  ${what!.padEnd(12)}${where}`] : [],
  );
  return ['', `Running, with the accounts in ${localFile(project)}:`, ...lines].join('\n');
}

/** The migrate step's services, in order: the framework's SQL, then the project's db/ (docs/database/migrations.md). */
const MIGRATE_STEPS = ['migrate-framework', 'migrate'];

export const warn = (line: string) => console.error(`unobase: warning: ${line}`);

/**
 * `unobase migrate`: applies the framework's SQL, then the project's db/, with Flyway, as the environment's
 * migrate.runner says (docs/database/migrations.md), at the database of the environment UB_ENV names: download,
 * Flyway's command line, downloaded once for the machine; docker, its image: the migrate services of compose.yaml
 * locally, else the image run with the same settings as the command line's (Linux on arm64, which has no download).
 * `all`: the project's services, when they are listed already.
 */
export async function migrate(
  project: Project,
  environment = process.env['UB_ENV'] || 'local',
  all?: readonly string[],
): Promise<void> {
  const settings = migrationSettings(project, environment);
  const runner = runnerOf(settings, project, environment);
  const warnings = await checkDatabase(settings, project, environment);
  const executable = runner === 'download' ? await installedFlyway() : '';
  // Flyway hides the address.
  console.log(`Migrating ${environment}: ${settings['db.name']} at ${settings['db.host']}:${settings['db.port']}`);
  // The project's run, the second, still makes its history table; but Flyway would take an empty db/ for a mistake, and
  // show all its settings.
  const empty = !existsSync(project.db) || !readdirSync(project.db, { recursive: true }).some((file) => String(file).endsWith('.sql'));
  const quiet = (run: number) => run === 1 && empty;
  const authorities = settings['db.ssl'] === 'verify-full' ? writeAuthorities() : undefined;
  try {
    if (runner === 'download') {
      const runs = flywayRuns(project, environment, { framework: frameworkSql(), db: project.db, authorities });
      runs.forEach((run, i) => runFlyway(executable, run, project.dir, quiet(i)));
    } else if (environment === 'local') {
      const there = all ?? services(project);
      MIGRATE_STEPS.forEach((name, i) => there.includes(name) && runService(project, name, quiet(i)));
    } else {
      // The folders as the container sees them, mounted read-only.
      const mounts = { framework: frameworkSql(), db: project.db, authorities };
      const runs = flywayRuns(project, environment, { framework: '/framework', db: '/db', authorities: authorities && AUTHORITIES });
      runs.forEach((run, i) => runImage(run, mounts, quiet(i)));
    }
    if (empty) console.log(`No SQL in ${inFolder(project, 'db')} yet: unobase new migration <name>, unobase new function <name>`);
  } catch (e) {
    const why = await blockedMigrations(settings, project, environment);
    throw why ? new CliError(why) : e;
  } finally {
    if (authorities) rmSync(dirname(authorities), { recursive: true, force: true });
    for (const warning of warnings) warn(warning);
  }
  // A function whose file was deleted stays in the database until a migration drops it: exposed, if in fn.
  const { withoutFile, stillPublic, uncalled, unlocked, past, zoneless } = await checkMigrated(settings, project, environment);
  for (const name of withoutFile) {
    const where = name.startsWith('fn.') ? 'still exposed at /api/rpc' : 'still in the database';
    warn(
      `${name}: no SQL file creates this function anymore, ${where}: drop it in a migration (${DOCS}/database/database-structure.md#removing-a-function)`,
    );
  }
  for (const name of stillPublic) {
    warn(
      `${name}: visitors can still call it: no SQL file says @public anymore, but its comment in the database does: write the comment again without it (${DOCS}/get-started/backend.md#who-may-call-public)`,
    );
  }
  for (const problem of uncalled) warn(problem);
  if (unlocked.length > 0) {
    warn(
      `${unlocked.join(', ')}: no row-level security: a function that forgets its WHERE answers everyone's rows: enable it in a migration, with a policy, FOR SELECT USING (true) for rows that everyone may read (${DOCS}/database/database-structure.md#policies-your-choice-and-the-recommended-way)`,
    );
  }
  if (past.length > 0) {
    warn(
      `${past.join(', ')}: a view reads its tables past their policies: a function that forgets its WHERE answers everyone's rows: write it WITH (security_invoker = true), or security_invoker = false for rows that everyone may read (${DOCS}/database/database-structure.md#views)`,
    );
  }
  if (zoneless.length > 0) {
    warn(
      `${zoneless.join(', ')}: timestamp forgets the time zone: make it timestamptz in a migration that says the time zone its values are in, or keep it in a time_zone column (${DOCS}/database/dates.md#a-timestamp-column-alone)`,
    );
  }
}

/** An environment's migrate.runner. */
function runnerOf(settings: Record<string, string>, project: Project, environment: string): 'docker' | 'download' {
  const runner = settings['migrate.runner'];
  if (!runner) {
    const place = environmentPlace(project.config, environment, (file) => join(project.unobase, file));
    throw new CliError(
      `migrate.runner is not set for ${environment}: docker or download, how unobase migrate runs Flyway, in ${place} (${DOCS}/database/migrations.md)`,
    );
  }
  if (runner !== 'docker' && runner !== 'download') {
    throw new CliError(`migrate.runner must be docker or download, got: ${runner}`);
  }
  return runner;
}

/**
 * The tables of a database of this machine as they were at one of the project's migrations, for `unobase pull`: the
 * framework's SQL, then the project's migrations up to `version` (null: none), without its functions and seeds, which
 * are written for its last one.
 */
export async function migrateUpTo(project: Project, version: string | null): Promise<void> {
  const runner = runnerOf(project.env, project, 'local');
  const executable = runner === 'download' ? await installedFlyway() : '';
  const only = (callbacks: string, db: string) => ({ FLYWAY_TARGET: version ?? '', FLYWAY_LOCATIONS: `${callbacks},${db}/migrations` });
  if (runner === 'docker') {
    runService(project, 'migrate-framework', true);
    if (version !== null) runService(project, 'migrate', true, only('filesystem:/framework/callbacks', 'filesystem:/db'));
    return;
  }
  const authorities = project.env['db.ssl'] === 'verify-full' ? writeAuthorities() : undefined;
  try {
    const [framework, own] = flywayRuns(project, 'local', { framework: frameworkSql(), db: project.db, authorities });
    runFlyway(executable, framework!, project.dir, true);
    if (version === null) return;
    const location = (...parts: string[]) => `filesystem:${join(...parts).replaceAll('\\', '/')}`;
    runFlyway(executable, { ...own!, ...only(location(frameworkSql(), 'callbacks'), location(project.db)) }, project.dir, true);
  } finally {
    if (authorities) rmSync(dirname(authorities), { recursive: true, force: true });
  }
}

/** Flyway's command line, downloaded if it isn't there yet (flyway.ts): its executable. */
const installedFlyway = () =>
  installFlyway({
    log: (line) => console.error(line),
    progress: progressLine((text) => process.stderr.write(text), process.stderr.isTTY === true, flywayArchive().size),
  });

interface MigratedCheck {
  withoutFile: string[];
  stillPublic: string[];
  uncalled: string[];
  unlocked: string[];
  past: string[];
  zoneless: string[];
}

/**
 * The functions no SQL file creates anymore, those still open to visitors, those nothing calls as they are, the tables
 * without row-level security, the views that read past it and the columns without a time zone, read with the migration account after Flyway's runs
 * (@unobase/core's functionsWithoutFile, stillPublicFunctions, uncalledFunctions, tablesWithoutRowSecurity,
 * viewsPastPolicies, columnsWithoutTimeZone). Loaded only here. A failed check warns: the
 * migration itself succeeded.
 */
async function checkMigrated(settings: Record<string, string>, project: Project, environment: string): Promise<MigratedCheck> {
  const { columnsWithoutTimeZone, functionsWithoutFile, stillPublicFunctions, tablesWithoutRowSecurity, uncalledFunctions, viewsPastPolicies } = await import('@unobase/core/internal');
  const sql = await connect(settings);
  try {
    return {
      withoutFile: await functionsWithoutFile(sql, project.db, environment, frameworkSql()),
      stillPublic: await stillPublicFunctions(sql, project.db, environment),
      uncalled: await uncalledFunctions(sql),
      unlocked: await tablesWithoutRowSecurity(sql),
      past: await viewsPastPolicies(sql),
      zoneless: await columnsWithoutTimeZone(sql),
    };
  } catch (e) {
    warn(`the database's functions and tables were not checked: ${(e as Error).message}`);
    return { withoutFile: [], stillPublic: [], uncalled: [], unlocked: [], past: [], zoneless: [] };
  } finally {
    await sql.end();
  }
}

/** One connection with the migration account. Loaded only here. */
export async function connect(settings: Record<string, string>): Promise<Sql> {
  const { default: postgres } = await import('postgres');
  const ssl = settings['db.ssl'];
  const sql = postgres({
    host: settings['db.host'],
    port: Number(settings['db.port']),
    database: settings['db.name'],
    username: settings['db.migration-user'],
    password: settings['db.migration-password'],
    max: 1,
    connection: { TimeZone: 'UTC' },
    onnotice: () => {},
    ...(ssl === 'disable' ? {} : { ssl: ssl === 'verify-full' ? ('verify-full' as const) : ('require' as const) }),
  });
  // Texts and numbers only: the backend's value types, which core's Sql carries, don't matter here.
  return sql as unknown as Sql;
}

/** How to start over, on this machine. */
const START_OVER = 'start over with an empty database (its data is deleted): unobase db-reset, then unobase up';

/** The PostgreSQL the framework is tested on: compose.yaml's. */
const TESTED_POSTGRES = 19;

/**
 * What Flyway and Java would say in thirty lines: no database there, a certificate they don't take, an account or a name it
 * refuses. On this machine, one made with other accounts; the name first: with another project's, its database would be
 * migrated. Without Docker (a PostgreSQL of the developer's), there is no other.
 */
export async function checkDatabase(settings: Record<string, string>, project: Project, environment: string): Promise<string[]> {
  const local = environment === 'local';
  try {
    if (local) checkName(project);
  } catch (e) {
    if (!(e instanceof NoDockerError)) throw e;
  }
  const { connectionProblem, OWN_AUTHORITY } = await import('@unobase/core/internal');
  const at = `${settings['db.host']}:${settings['db.port']}`;
  const place = environmentPlace(project.config, environment, (file) => inFolder(project, file));
  const sql = await connect(settings);
  try {
    const [version] = await sql<{ number: number; name: string }[]>`
      SELECT current_setting('server_version_num')::int AS number, current_setting('server_version') AS name`;
    if (Math.trunc(version!.number / 10_000) === TESTED_POSTGRES) return [];
    return [`PostgreSQL ${version!.name} at ${at}: Unobase is tested on ${TESTED_POSTGRES} only (${DOCS}/deploy/hosted-postgres.md#what-the-database-must-offer)`];
  } catch (e) {
    const { code, message } = e as Error & { code?: string };
    const problem = connectionProblem(e);
    if (problem === 'certificate') {
      throw new CliError(
        `The database at ${at}: its certificate isn't accepted (db.ssl: verify-full): ${message}. A provider with its own certificate ` +
          `authority: NODE_EXTRA_CA_CERTS=<its .pem file>, here and where the backend runs (${OWN_AUTHORITY})`,
      );
    }
    if (problem === 'refused') {
      throw new CliError(
        local
          ? `The database at ${at} refuses this account: ${message}. PostgreSQL keeps the name, the account and the password ` +
            `of its first start: put them back in ${localFile(project)}, or ${START_OVER}.`
          : `The database at ${at} refuses: ${message}. Its owner's account and its name: db.migration-user, db.migration-password ` +
            `and db.name, in ${place}.`,
      );
    }
    // Refused, or closed at once: Docker Desktop still answers for a container that has gone.
    if (problem === 'unreachable' || (e as Error).name !== 'PostgresError') {
      throw new CliError(
        `No database answers at ${at} (${code ?? message}): ` +
          (local ? 'unobase up starts it.' : `check db.host and db.port, in ${place}, and that it accepts connections from this machine.`),
      );
    }
    return []; // Anything else: Flyway says it.
  } finally {
    await sql.end();
  }
}

/** Flyway's "run repair", which would hide the difference, in the builder's terms. */
async function blockedMigrations(settings: Record<string, string>, project: Project, environment: string): Promise<string | null> {
  const { blockedByHistory } = await import('@unobase/core/internal');
  const sql = await connect(settings);
  try {
    const { framework, project: own } = await blockedByHistory(sql, project.db, environment, frameworkSql());
    const local = environment === 'local';
    if (framework.length > 0) {
      return (
        "Unobase's own tables changed since this database was made, and before Unobase 1.0 they aren't updated in place" +
        `${local ? `: ${START_OVER}` : ' (its changelog says what changed)'}.`
      );
    }
    if (own.length === 0) return null;
    return (
      `the migrations don't follow what this database ran, each once:\n  ${own.join('\n  ')}` +
      (local ? `\nOr, on this machine, ${START_OVER}.` : '')
    );
  } catch {
    return null; // Flyway's own error stands.
  } finally {
    await sql.end();
  }
}

/**
 * TLS to the database as db.ssl says, the backend's (docs/deploy/hosted-postgres.md): verify-full checks the server's
 * certificate with the same authorities as the backend's, Node's, given to Java as a file.
 */
function jdbcSsl(ssl: string, authorities: string | undefined): string {
  if (ssl !== 'verify-full') return `sslmode=${ssl}`;
  return `sslmode=verify-full&sslrootcert=${encodeURIComponent((authorities ?? '').replaceAll('\\', '/'))}`;
}

/** Where Flyway's image has them. */
const AUTHORITIES = '/authorities.pem';

/** The authorities Node trusts here, with NODE_EXTRA_CA_CERTS's: a file, in a folder of its own. */
function writeAuthorities(): string {
  const file = join(mkdtempSync(join(tmpdir(), 'unobase-')), 'authorities.pem');
  writeFileSync(file, getCACertificates('default').join('\n'));
  return file;
}

/**
 * The two Flyway runs of `unobase migrate`, as the Flyway command line's settings (environment variables): the same as
 * the migrate services of compose.yaml, with the environment's database, as its backend gets it: the files' settings,
 * their `${…}` from this machine's variables.
 */
function flywayRuns(project: Project, environment: string, { framework, db, authorities }: Folders): Record<string, string>[] {
  const settings = migrationSettings(project, environment);
  const get = (key: string) => setting(project, key, environment, settings);
  const location = (...parts: string[]) => `filesystem:${join(...parts).replaceAll('\\', '/')}`;
  const shared = {
    FLYWAY_URL: `jdbc:postgresql://${get('db.host')}:${get('db.port')}/${get('db.name')}?${jdbcSsl(get('db.ssl'), authorities)}`,
    FLYWAY_USER: get('db.migration-user'),
    FLYWAY_PASSWORD: get('db.migration-password'),
    FLYWAY_CREATE_SCHEMAS: 'true',
    // A deleted function or seed file (repeatable) doesn't stop a database that ran it (docs/database/database-structure.md).
    FLYWAY_IGNORE_MIGRATION_PATTERNS: '*:future,repeatable:missing',
    // Only for the framework's callbacks: ${…} is text in the project's SQL.
    FLYWAY_PLACEHOLDER_PREFIX: '${ub:',
    FLYWAY_PLACEHOLDERS_APP_USER: get('db.app-user'),
    FLYWAY_PLACEHOLDERS_APP_PASSWORD: get('db.app-password'),
    REDGATE_DISABLE_TELEMETRY: 'true',
    // Java gives the connection this machine's time zone (docs/database/dates.md).
    FLYWAY_INIT_SQL: "SET TimeZone = 'UTC'",
  };
  const callbacks = location(framework, 'callbacks');
  return [
    {
      ...shared,
      FLYWAY_LOCATIONS: [callbacks, location(framework, 'migrations'), location(framework, 'functions')].join(','),
      FLYWAY_DEFAULT_SCHEMA: 'ub',
      FLYWAY_SCHEMAS: 'ub',
    },
    {
      ...shared,
      FLYWAY_LOCATIONS: [
        callbacks,
        ...migrationFolders(environment).map((f) => location(db, f)),
      ].join(','),
      FLYWAY_DEFAULT_SCHEMA: 'public',
      FLYWAY_SCHEMAS: 'public',
      // The database may already have something in public: every migration still runs, from the first.
      FLYWAY_BASELINE_ON_MIGRATE: 'true',
      FLYWAY_BASELINE_VERSION: '0',
    },
  ];
}

/** What a migration reads: the database, its accounts, TLS, and the runner. */
const MIGRATION_KEYS = [
  'db.host',
  'db.port',
  'db.name',
  'db.ssl',
  'db.migration-user',
  'db.migration-password',
  'db.app-user',
  'db.app-password',
  'migrate.runner',
];

/**
 * An environment's settings, as its backend gets them: the files' settings, their `${…}` from this machine's variables
 * (local: this machine's own, project.env). Another environment's: only what a migration reads, or `keys`, so its job
 * needs the database's secrets, none of the app's (the auth secret, SMTP…).
 */
export function migrationSettings(project: Project, environment: string, keys: readonly string[] = MIGRATION_KEYS): Record<string, string> {
  if (!(ENVIRONMENTS as readonly string[]).includes(environment)) {
    // As the backend: the project's own environment needs its seeds folder (docs/get-started/configuration.md).
    if (!ENVIRONMENT_NAME.test(environment)) {
      throw new CliError(`UB_ENV=${environment}: an environment's name is lowercase letters, digits and dashes (${ENVIRONMENTS.join(', ')} or your own)`);
    }
    if (!existsSync(join(project.db, 'seeds', environment))) {
      throw new CliError(`UB_ENV=${environment}: no ${inFolder(project, 'db', 'seeds', environment)}/ folder`);
    }
  }
  if (environment === 'local') return project.env;
  let written: Record<string, string>;
  try {
    written = environmentSettings(project.config, environment, null);
  } catch (e) {
    throw cliError(e);
  }
  const settings: Record<string, string> = {};
  const problems: string[] = [];
  for (const key of keys) {
    if (written[key] === undefined) continue;
    const resolved = resolvePlaceholders(written[key], process.env);
    settings[key] = resolved.value;
    for (const ref of resolved.missing) {
      problems.push(`${key}: \${${ref}} is not set (${environmentPlace(project.config, environment)})`);
    }
  }
  if (problems.length > 0) throw new CliError(problems.join('\n'));
  checkAddresses(settings, environmentPlace(project.config, environment, (file) => inFolder(project, file)));
  return settings;
}

/** What Flyway reads: the framework's SQL, the project's, and with verify-full the authorities. */
interface Folders {
  framework: string;
  db: string;
  authorities?: string | undefined;
}

/**
 * `docker run`'s arguments for one Flyway run in its image: the folders read-only, the settings by name (their values
 * from the environment). On Linux the machine's network, so a db.host of localhost (PostgreSQL on the same VM, an SSH
 * tunnel) is the machine's; Docker Desktop (Windows, macOS) keeps its own, where the machine is host.docker.internal.
 */
function imageArgs(settings: Record<string, string>, mounts: Folders): string[] {
  return [
    'run',
    '--rm',
    ...(process.platform === 'linux' ? ['--network', 'host'] : []),
    '-v',
    `${mounts.framework}:/framework:ro`,
    '-v',
    `${mounts.db}:/db:ro`,
    ...(mounts.authorities ? ['-v', `${mounts.authorities}:${AUTHORITIES}:ro`] : []),
    ...Object.keys(settings).flatMap((name) => ['-e', name]),
    FLYWAY_IMAGE,
    'migrate',
  ];
}

/** One Flyway run of migrate.runner: docker in the local environment: its service of compose.yaml, `more` over its settings. */
function runService(project: Project, name: string, quiet: boolean, more: Record<string, string> = {}): void {
  const settings = Object.entries(more).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
  const status = runCompose(project, ['run', '--rm', '--no-deps', ...settings, name], quiet);
  if (status !== 0) throw new CliError(`flyway migrate failed (exit code ${status})`);
}

/**
 * One Flyway run of migrate.runner: docker outside the local environment, in its image: the settings passed by name
 * (`-e NAME`, their values from this process: no password on the command line), none of this shell's FLYWAY_*.
 */
function runImage(settings: Record<string, string>, mounts: Folders, quiet: boolean): void {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('FLYWAY_')));
  const result = spawnSync('docker', imageArgs(settings, mounts), { stdio: shown(quiet), env: { ...env, ...settings } });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
    throw new CliError('docker is not installed, or not on the PATH (migrate.runner: docker)');
  }
  if (result.error) throw new CliError(`docker: ${result.error.message}`);
  if (result.status !== 0) throw new CliError(`flyway migrate failed (exit code ${result.status ?? result.signal})`);
}

/**
 * One Flyway run of migrate.runner: download, `flyway migrate` with only these settings: none of this shell's FLYWAY_*
 * variables (one run's history table would leak into the other).
 */
function runFlyway(executable: string, settings: Record<string, string>, cwd: string, quiet: boolean): void {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('FLYWAY_')));
  // On Windows the command is flyway.cmd, a batch file: run by cmd.exe, its path quoted (spaces in the user's folder),
  // the line as written (/s keeps the inner quotes); the arguments are fixed.
  const windows = process.platform === 'win32';
  const result = spawnSync(
    windows ? (process.env['ComSpec'] ?? 'cmd.exe') : executable,
    windows ? ['/d', '/s', '/c', `""${executable}" migrate"`] : ['migrate'],
    { cwd, stdio: shown(quiet), env: { ...env, ...settings }, windowsVerbatimArguments: windows },
  );
  if (result.error) throw new CliError(`flyway: ${result.error.message}`);
  if (result.status !== 0) throw new CliError(`flyway migrate failed (exit code ${result.status ?? result.signal})`);
}

/** The framework's SQL: the sql/ folder of @unobase/core. */
export function frameworkSql(): string {
  const core = corePackage();
  const sql = join(core, 'sql');
  if (!existsSync(join(sql, 'migrations')))
    throw new CliError(`The framework's SQL is missing: no sql/ folder in ${core}`);
  return sql;
}

/** What `docker compose config` says of the project's services. */
const composeConfig = (project: Project, ...what: string[]): string => readConfig(composeCommand(project, frameworkSql()), ...what);

/** The same, of the files of this command. */
function readConfig(command: ComposeCommand, ...what: string[]): string {
  const listed = spawnSync('docker', [...command.args, 'config', ...what], {
    cwd: command.cwd,
    encoding: 'utf8',
    env: { ...process.env, ...command.env },
  });
  if ((listed.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
    throw new CliError('docker is not installed, or not on the PATH (unobase runs the services with Docker Compose)');
  }
  if (listed.error || listed.status !== 0) {
    throw new CliError(`docker compose config failed: ${listed.error?.message ?? listed.stderr.trim()}`);
  }
  return listed.stdout;
}

const lines = (text: string) => text.split(/\r?\n/).filter((line) => line !== '');

/** The project's services (without a profile). */
const services = (project: Project) => lines(composeConfig(project, '--services'));

/** Every profile of the project's own services (the demo's Keycloak): down stops them too. */
const everyProfile = (project: Project) => lines(composeConfig(project, '--profiles')).flatMap((p) => ['--profile', p]);

/** `unobase down`: stops every service; the data stays. */
export function down(project: Project): void {
  checkName(project);
  compose(project, ...everyProfile(project), 'down');
}

/**
 * `unobase db-reset`: stops every service and deletes the data: the database and storage volumes, and the uploaded files
 * of storage.type: local, when they are in the Unobase folder's data/, which holds only what this machine wrote.
 */
export function dbReset(project: Project): void {
  checkName(project);
  compose(project, ...everyProfile(project), 'down', '-v');
  const written = project.env['storage.local.path'];
  const files = written && resolve(project.unobase, written);
  if (files && existsSync(files)) {
    if (files.startsWith(join(project.unobase, 'data') + sep)) rmSync(files, { recursive: true, force: true, maxRetries: 3 });
    else console.log(`The uploaded files are still in ${files} (storage.local.path): unobase deletes only what is in ${inFolder(project, 'data')}/.`);
  }
  console.log('The data is deleted. unobase up starts again, with an empty database.');
}

/**
 * `unobase config [--env <name>]`: an environment's settings, as unobase.yaml gives them (`${…}` as written), and the
 * variables each part of its deployment runs with (docs/deploy/README.md): the backend's never have the owner's password.
 * Each environment, local too, must have what the backend and the migrations require, written or as `${…}`, a deployment
 * its own addresses: else a CliError naming what is missing.
 */
export function configReport(project: Project, name = 'local', format = 'text'): string {
  if (format !== 'text' && format !== 'json') throw new CliError(`--format must be text or json, got: ${format}`);
  let variables: Record<string, string>;
  try {
    variables = environmentSettings(project.config, name, null);
  } catch (e) {
    throw cliError(e);
  }
  // The file the environment is written in: unobase.yaml, or its own.
  const file = inFolder(project, project.config.sources[name] ?? project.config.file);
  const place = environmentPlace(project.config, name, (written) => inFolder(project, written));
  const { server } = projectApps(variables, place);
  const missing = missingSettings(variables);
  if (missing.length > 0) throw new CliError(`${place}: ${missing.join(', ')} required, written or as \${NAME}`);
  if (name !== 'local') checkAddresses(variables, place);
  const settings = Object.fromEntries(
    Object.entries(variables)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  const provided = placeholders(project.config, name).map((variable) => ({
    ...variable,
    for: RUNS.filter(({ reads }) =>
      Object.entries(settings).some(([key, value]) => reads(key, server) && new RegExp(`\\$\\{${variable.name}[:}]`).test(value)),
    ).map((run) => run.name),
  }));
  if (format === 'json') {
    return JSON.stringify({ environment: name, file, settings, variables: provided }, null, 2) + '\n';
  }
  const width = Math.max(0, ...Object.keys(settings).map((k) => k.length));
  const lines = [
    `${name} (${file}):`,
    ...Object.entries(settings).map(([key, value]) => `  ${key.padEnd(width)}  ${value}`),
  ];
  if (name !== 'local') {
    lines.push('');
    for (const run of RUNS) {
      const names = provided
        .filter((variable) => variable.for.includes(run.name))
        .map((p) => (p.default === undefined ? p.name : `${p.name} (default ${p.default})`));
      if (run.environment) names.unshift(`UB_ENV=${name}`);
      if (names.length > 0) lines.push(`${run.says} with: ${names.join(', ')}.`);
    }
  }
  return lines.join('\n') + '\n';
}

/** What runs with a deployment's variables, each with those of the settings it reads. */
const RUNS: readonly { name: string; says: string; reads: (key: string, server: string) => boolean; environment: boolean }[] = [
  { name: 'backend', says: 'Its backend starts', reads: isBackendKey, environment: true },
  { name: 'migrate', says: 'unobase migrate runs', reads: (key) => MIGRATION_KEYS.includes(key), environment: true },
  { name: 'frontend-config', says: 'unobase frontend-config runs', reads: isFrontendKey, environment: false },
];

/** A database setting: the environment, else the project's local settings (unobase.yaml). */
function setting(project: Project, key: string, environment: string, settings: Record<string, string>): string {
  const value = settings[key];
  if (value) return value;
  const place = environmentPlace(project.config, environment, (file) => join(project.unobase, file));
  throw new CliError(`${key} is empty: see ${place}`);
}

/** The folder of @unobase/core, installed with this package. */
function corePackage(): string {
  try {
    return dirname(createRequire(import.meta.url).resolve('@unobase/core/package.json'));
  } catch {
    throw new CliError('@unobase/core is not installed: npm install @unobase/core (pnpm add, yarn add)');
  }
}
