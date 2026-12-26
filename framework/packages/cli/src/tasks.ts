/**
 * The commands that run things for a project (docs/get-started/cli.md): its Docker Compose services, the migrations, and the
 * TypeScript types of its API.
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
  missingSettings,
  placeholders,
  resolvePlaceholders,
} from '@unobase/core/settings';

import { isBackendKey, typesConfig, typesConfigPath } from './backend-config.ts';
import { checkAddresses, cliError, composeSettings } from './config.ts';
import { checkName, checkPorts, createVolume, NoDockerError } from './docker.ts';
import { ENVIRONMENT_NAME, ENVIRONMENTS } from './files.ts';
import { FLYWAY_IMAGE, flywayArchive, installFlyway, progressLine } from './flyway.ts';
import { FRONTEND_KEYS } from './frontend-config.ts';
import { CliError, inFolder, localFile, type Project } from './project.ts';

/** The framework's Compose file, part of this package: the services of every project (docs/contributing/development-and-testing.md). */
export const FRAMEWORK_COMPOSE = fileURLToPath(new URL('../compose/compose.yaml', import.meta.url));

/**
 * How the CLI runs Docker Compose for a project: the framework's compose.yaml, then the project's own services on top
 * (unobase/compose.yaml, unobase/compose.override.yaml, when there), with unobase/ as the project folder (relative
 * paths are from there), the project's name, its local settings (as variables: no file) and where its SQL and the
 * framework's are.
 */
export function composeCommand(
  project: Project,
  frameworkSql: string,
): { args: string[]; cwd: string; env: Record<string, string> } {
  const files = [FRAMEWORK_COMPOSE, ...['compose.yaml', 'compose.override.yaml'].map((f) => join(project.unobase, f))];
  return {
    args: [
      'compose',
      '--project-name',
      project.name,
      '--project-directory',
      project.unobase,
      ...files.filter((f, i) => i === 0 || existsSync(f)).flatMap((f) => ['--file', f]),
    ],
    // Where Docker runs: unobase/, where the commands run (the paths of `unobase compose`'s arguments).
    cwd: project.unobase,
    env: {
      ...composeSettings(project.config, project.env),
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
  await migrate(project, { ...STEPS, services: () => Object.keys(all) }, 'local');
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

/** What `unobase migrate` does, apart from deciding which (tests give their own). */
export interface MigrateSteps {
  /** The project's services: Docker Compose lists them, so only when it runs the migrations. */
  services: (project: Project) => string[];
  /** One Flyway run in its service of compose.yaml. */
  service: (project: Project, name: string, quiet: boolean) => void;
  /** Flyway's command line, downloaded if it isn't there yet (flyway.ts): its executable. */
  install: () => Promise<string>;
  /** One Flyway run: `flyway migrate` with these settings (environment variables). */
  flyway: (executable: string, settings: Record<string, string>, cwd: string, quiet: boolean) => void;
  /** One Flyway run in its image (`docker run`), the framework's SQL and the project's db/ mounted. */
  image: (settings: Record<string, string>, mounts: ImageMounts, quiet: boolean) => void;
  frameworkSql: () => string;
  /**
   * In the migrated database, `schema.name`: the functions no SQL file creates anymore, and those visitors can still call
   * though no SQL file says `@public` anymore; and a warning for each one nothing calls as it is.
   */
  functions: (settings: Record<string, string>, project: Project, environment: string) => Promise<FunctionsCheck>;
  /**
   * Before the migration: the database runs and takes its account, and on this machine is this project's; else a
   * CliError. What to warn of, once migrated.
   */
  ready: (settings: Record<string, string>, project: Project, environment: string) => Promise<string[]>;
  /** After a run that failed: why the files can't follow the database's history, when that is the reason. */
  blocked: (settings: Record<string, string>, project: Project, environment: string) => Promise<string | null>;
  log: (line: string) => void;
  warn: (line: string) => void;
}

const STEPS: MigrateSteps = {
  services: (project) => services(project),
  service: runService,
  install: () =>
    installFlyway({
      log: (line) => console.error(line),
      progress: progressLine((text) => process.stderr.write(text), process.stderr.isTTY === true, flywayArchive().size),
    }),
  flyway: runFlyway,
  image: runImage,
  functions: checkFunctions,
  ready: checkDatabase,
  blocked: blockedMigrations,
  log: (line) => console.log(line),
  warn: (line) => console.error(`unobase: warning: ${line}`),
  frameworkSql: () => frameworkSql(),
};

/**
 * `unobase migrate`: applies the framework's SQL, then the project's db/, with Flyway, as the environment's
 * migrate.runner says (docs/database/migrations.md), at the database of the environment UB_ENV names: download,
 * Flyway's command line, downloaded once for the machine; docker, its image: the migrate services of compose.yaml
 * locally, else the image run with the same settings as the command line's (Linux on arm64, which has no download).
 */
export async function migrate(
  project: Project,
  steps: MigrateSteps = STEPS,
  environment = process.env['UB_ENV'] || 'local',
): Promise<void> {
  const settings = migrationSettings(project, environment);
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
  const warnings = await steps.ready(settings, project, environment);
  const executable = runner === 'download' ? await steps.install() : '';
  // Flyway hides the address.
  steps.log(`Migrating ${environment}: ${settings['db.name']} at ${settings['db.host']}:${settings['db.port']}`);
  // The project's run, the second, still makes its history table; but Flyway would take an empty db/ for a mistake, and
  // show all its settings.
  const empty = !existsSync(project.db) || !readdirSync(project.db, { recursive: true }).some((file) => String(file).endsWith('.sql'));
  const quiet = (run: number) => run === 1 && empty;
  const authorities = settings['db.ssl'] === 'verify-full' ? writeAuthorities() : undefined;
  try {
    if (runner === 'download') {
      const runs = flywayRuns(project, steps.frameworkSql(), environment, project.db, authorities);
      runs.forEach((run, i) => steps.flyway(executable, run, project.dir, quiet(i)));
    } else if (environment === 'local') {
      const all = steps.services(project);
      MIGRATE_STEPS.forEach((name, i) => all.includes(name) && steps.service(project, name, quiet(i)));
    } else {
      // The folders as the container sees them, mounted read-only.
      const mounts = { framework: steps.frameworkSql(), db: project.db, authorities };
      flywayRuns(project, '/framework', environment, '/db', authorities && AUTHORITIES).forEach((run, i) => steps.image(run, mounts, quiet(i)));
    }
    if (empty) steps.log(`No SQL in ${inFolder(project, 'db')} yet: unobase new migration <name>, unobase new function <name>`);
  } catch (e) {
    const why = await steps.blocked(settings, project, environment);
    throw why ? new CliError(why) : e;
  } finally {
    if (authorities) rmSync(dirname(authorities), { recursive: true, force: true });
    for (const warning of warnings) steps.warn(warning);
  }
  // A function whose file was deleted stays in the database until a migration drops it: exposed, if in fn.
  const { withoutFile, stillPublic, uncalled } = await steps.functions(settings, project, environment);
  for (const name of withoutFile) {
    const where = name.startsWith('fn.') ? 'still exposed at /api/rpc' : 'still in the database';
    steps.warn(
      `${name}: no SQL file creates this function anymore, ${where}: drop it in a migration (${DOCS}/database/database-structure.md#removing-a-function)`,
    );
  }
  for (const name of stillPublic) {
    steps.warn(
      `${name}: visitors can still call it: no SQL file says @public anymore, but its comment in the database does: write the comment again without it (${DOCS}/get-started/backend.md#who-may-call-public)`,
    );
  }
  for (const problem of uncalled) steps.warn(problem);
}

interface FunctionsCheck {
  withoutFile: string[];
  stillPublic: string[];
  uncalled: string[];
}

/**
 * The functions no SQL file creates anymore, those still open to visitors, and those nothing calls as they are, read with
 * the migration account after Flyway's runs (@unobase/core's functionsWithoutFile, stillPublicFunctions, uncalledFunctions). Loaded only here. A failed check warns: the migration itself succeeded.
 */
async function checkFunctions(settings: Record<string, string>, project: Project, environment: string): Promise<FunctionsCheck> {
  const { functionsWithoutFile, stillPublicFunctions, uncalledFunctions } = await import('@unobase/core/internal');
  const sql = await connect(settings);
  try {
    return {
      withoutFile: await functionsWithoutFile(sql, project.db, environment, frameworkSql()),
      stillPublic: await stillPublicFunctions(sql, project.db, environment),
      uncalled: await uncalledFunctions(sql),
    };
  } catch (e) {
    console.error(`unobase: warning: the database's functions were not checked: ${(e as Error).message}`);
    return { withoutFile: [], stillPublic: [], uncalled: [] };
  } finally {
    await sql.end();
  }
}

/** One connection with the migration account. Loaded only here. */
async function connect(settings: Record<string, string>): Promise<Sql> {
  const { default: postgres } = await import('postgres');
  const ssl = settings['db.ssl'];
  const sql = postgres({
    host: settings['db.host'],
    port: Number(settings['db.port']),
    database: settings['db.name'],
    username: settings['db.migration-user'],
    password: settings['db.migration-password'],
    max: 1,
    onnotice: () => {},
    ...(ssl === 'disable' ? {} : { ssl: ssl === 'verify-full' ? ('verify-full' as const) : ('require' as const) }),
  });
  // Texts and numbers only: the backend's value types, which core's Sql carries, don't matter here.
  return sql as unknown as Sql;
}

/** How to start over, on this machine. */
const START_OVER = 'start over with an empty database (its data is deleted): unobase db-reset, then unobase up';

/** The PostgreSQL the framework is tested on: compose.yaml's. */
export const TESTED_POSTGRES = 19;

/**
 * What Flyway and Java would say in thirty lines: no database there, a certificate they don't take, an account or a name it
 * refuses. On this machine, one made with other accounts; the name first: with another project's, its database would be
 * migrated. Without Docker (a PostgreSQL of the developer's), there is no other.
 */
async function checkDatabase(settings: Record<string, string>, project: Project, environment: string): Promise<string[]> {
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
export function flywayRuns(
  project: Project,
  frameworkSql: string,
  environment = 'local',
  db = project.db,
  authorities?: string,
): Record<string, string>[] {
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
    FLYWAY_PLACEHOLDERS_APP_USER: get('db.app-user'),
    FLYWAY_PLACEHOLDERS_APP_PASSWORD: get('db.app-password'),
    REDGATE_DISABLE_TELEMETRY: 'true',
  };
  const callbacks = location(frameworkSql, 'callbacks');
  return [
    {
      ...shared,
      FLYWAY_LOCATIONS: [callbacks, location(frameworkSql, 'migrations'), location(frameworkSql, 'functions')].join(
        ',',
      ),
      FLYWAY_DEFAULT_SCHEMA: 'ub',
      FLYWAY_SCHEMAS: 'ub',
    },
    {
      ...shared,
      FLYWAY_LOCATIONS: [
        callbacks,
        ...['migrations', 'functions', ...seedFolders(environment)].map((f) =>
          location(db, f),
        ),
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
 * (local: this machine's own, project.env). Another environment's: only what a migration reads, so its job needs the
 * database's secrets, none of the app's (the auth secret, SMTP…).
 */
function migrationSettings(project: Project, environment: string): Record<string, string> {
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
  for (const key of MIGRATION_KEYS) {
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

/** The seeds the environment runs: shared/, then its own; none in production (docs/database/database-structure.md, "Seeds"). */
function seedFolders(environment: string): string[] {
  return environment === 'production' ? [] : ['seeds/shared', `seeds/${environment}`];
}

/** On this machine, what Flyway's image reads: the SQL, and with verify-full the authorities. */
interface ImageMounts {
  framework: string;
  db: string;
  authorities?: string | undefined;
}

/**
 * `docker run`'s arguments for one Flyway run in its image: the folders read-only, the settings by name (their values
 * from the environment). On Linux the machine's network, so a db.host of localhost (PostgreSQL on the same VM, an SSH
 * tunnel) is the machine's; Docker Desktop (Windows, macOS) keeps its own, where the machine is host.docker.internal.
 */
export function imageArgs(
  settings: Record<string, string>,
  mounts: ImageMounts,
  platform: string = process.platform,
): string[] {
  return [
    'run',
    '--rm',
    ...(platform === 'linux' ? ['--network', 'host'] : []),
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

/** One Flyway run of migrate.runner: docker in the local environment: its service of compose.yaml. */
function runService(project: Project, name: string, quiet: boolean): void {
  const status = runCompose(project, ['run', '--rm', '--no-deps', name], quiet);
  if (status !== 0) throw new CliError(`flyway migrate failed (exit code ${status})`);
}

/**
 * One Flyway run of migrate.runner: docker outside the local environment, in its image: the settings passed by name
 * (`-e NAME`, their values from this process: no password on the command line), none of this shell's FLYWAY_*.
 */
function runImage(settings: Record<string, string>, mounts: ImageMounts, quiet: boolean): void {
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
function frameworkSql(): string {
  const core = installedPackage('core');
  const sql = join(core, 'sql');
  if (!existsSync(join(sql, 'migrations')))
    throw new CliError(`The framework's SQL is missing: no sql/ folder in ${core}`);
  return sql;
}

/** What `docker compose config` says of the project's services. */
function composeConfig(project: Project, ...what: string[]): string {
  const command = composeCommand(project, frameworkSql());
  const listed = spawnSync('docker', [...command.args, 'config', ...what], {
    cwd: project.dir,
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
      Object.entries(settings).some(([key, value]) => reads(key) && new RegExp(`\\$\\{${variable.name}[:}]`).test(value)),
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
const RUNS: readonly { name: string; says: string; reads: (key: string) => boolean; environment: boolean }[] = [
  { name: 'backend', says: 'Its backend starts', reads: isBackendKey, environment: true },
  { name: 'migrate', says: 'unobase migrate runs', reads: (key) => MIGRATION_KEYS.includes(key), environment: true },
  { name: 'frontend-config', says: 'unobase frontend-config runs', reads: (key) => FRONTEND_KEYS.includes(key), environment: false },
];

export interface TypesOptions {
  out?: string[];
  name?: string;
  endpoints?: string;
  spec?: string;
  check?: boolean;
}

/**
 * `unobase types`: the project's TypeScript types, the same for its frontend and its backend (docs/database/types.md),
 * from its local database and its backend's openapi.yaml. Settings: flags, else unobase.yaml's types.
 */
export function types(project: Project, options: TypesOptions): void {
  const { args, cwd, env } = typesCommand(project, options);
  typesConfig(project);
  const result = spawnSync(process.execPath, args, { cwd, stdio: 'inherit', env });
  if (result.status !== 0) {
    throw new CliError(`unobase types failed${options.check ? '' : ' (is the database up? unobase up)'}`);
  }
}

/**
 * What `unobase types` runs: the script, its arguments, its folder and its variables. Every path, the flags' and
 * unobase.yaml's, is from the Unobase folder, where the command runs (and unobase.yaml is).
 */
export function typesCommand(project: Project, options: TypesOptions): { args: string[]; cwd: string; env: NodeJS.ProcessEnv } {
  const settings = project.config.types ?? {};
  const outs = options.out ?? settings.out ?? [];
  const name = options.name ?? settings.name;
  const endpoints = options.endpoints ?? settings.endpoints;
  const spec = options.spec ?? settings.spec;
  if (endpoints && !spec) {
    throw new CliError(
      `--endpoints needs the backend's spec: --spec <openapi.yaml>, or types.spec in ${inFolder(project, project.config.file)}`,
    );
  }
  if (outs.length === 0 || !name) {
    throw new CliError(
      'Where should the types go? Pass --out <file.ts> --name <TypeName> (and --endpoints <TypeName> --spec <openapi.yaml> for ' +
        `your backend's endpoints), or set them in ${inFolder(project, project.config.file)}: types: { out, name, endpoints, spec }`,
    );
  }
  // The TypeScript source in this repository, the compiled script in the npm package (Node runs no .ts from node_modules).
  const openapi = installedPackage('openapi');
  const source = join(openapi, 'src', 'cli', 'types.ts');
  const script = existsSync(source) ? source : join(openapi, 'dist', 'cli', 'types.js');
  // Each --out as written: the script reads it from its folder, the Unobase folder, and shows it so.
  // Its settings, as a backend's: the config.yaml types writes, the local ones (its database).
  const args = [script, '--config', typesConfigPath(project), ...outs.flatMap((out) => ['--out', out])];
  args.push('--name', name, '--command', 'unobase types');
  if (endpoints) args.push('--endpoints', endpoints);
  // Your backend's spec, for its endpoints' types.
  if (spec) args.push('--spec', resolve(project.unobase, spec));
  // The names chosen for some tables and types (types.names).
  for (const [sql, type] of Object.entries(settings.names ?? {})) args.push('--rename', `${sql}=${type}`);
  if (options.check) args.push('--check');
  return {
    args,
    cwd: project.unobase,
    // ${…} from this machine's variables, as a backend's.
    env: process.env,
  };
}

/** A database setting: the environment, else the project's local settings (unobase.yaml). */
function setting(project: Project, key: string, environment = 'local', settings = project.env): string {
  const value = settings[key];
  if (value) return value;
  const place = environmentPlace(project.config, environment, (file) => join(project.unobase, file));
  throw new CliError(`${key} is empty: see ${place}`);
}

/** The folder of an installed @unobase package (a dependency of this one). */
function installedPackage(name: 'core' | 'openapi'): string {
  try {
    return dirname(createRequire(import.meta.url).resolve(`@unobase/${name}/package.json`));
  } catch {
    throw new CliError(`@unobase/${name} is not installed: npm install @unobase/${name} (pnpm add, yarn add)`);
  }
}
