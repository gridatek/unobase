/**
 * The commands that run things for a project (docs/get-started/cli.md): its Docker Compose services, the migrations, the
 * TypeScript types of its API, its backend in dev mode, and the framework's admin.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  environmentPlace,
  environmentSettings,
  missingSettings,
  placeholders,
  resolvePlaceholders,
} from '@unobase/core/settings';

import { adminConfig, typesConfig, typesConfigPath } from './backend-config.ts';
import { cliError, composeSettings } from './config.ts';
import { ENVIRONMENT_NAME, ENVIRONMENTS } from './files.ts';
import { FLYWAY_IMAGE, flywayArchive, installFlyway, progressLine } from './flyway.ts';
import { command, projectPackageManager } from './package-manager.ts';
import { CliError, inFolder, type Project } from './project.ts';

/** Runs a command in the project folder, showing its output; throws when it fails. */
function run(
  project: Project,
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): void {
  const result = spawnSync(command, args, { cwd: options.cwd ?? project.dir, stdio: 'inherit', env: options.env });
  if (result.error) {
    throw new CliError(
      (result.error as NodeJS.ErrnoException).code === 'ENOENT'
        ? `${command} is not installed, or not on the PATH`
        : `${command}: ${result.error.message}`,
    );
  }
  if (result.status !== 0) {
    throw new CliError(`${[command, ...args].join(' ')} failed (exit code ${result.status ?? result.signal})`);
  }
}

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

const compose = (project: Project, ...args: string[]) => {
  const command = composeCommand(project, frameworkSql());
  run(project, 'docker', [...command.args, ...args], { env: { ...process.env, ...command.env } });
};

/** `unobase compose <arguments>`: any Docker Compose command on the project's services (logs, ps, exec...). */
export function composeAny(project: Project, args: string[]): number {
  const command = composeCommand(project, frameworkSql());
  const result = spawnSync('docker', [...command.args, ...args], {
    cwd: command.cwd,
    stdio: 'inherit',
    env: { ...process.env, ...command.env },
  });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
    throw new CliError('docker is not installed, or not on the PATH');
  }
  if (result.error) throw new CliError(`docker: ${result.error.message}`);
  return result.status ?? 1;
}

/**
 * `unobase up`: the project's services (every one without a profile: PostgreSQL, storage, Mailpit), then the
 * migrations. Its apps run on their own: the builder's backend and frontend.
 */
export async function up(project: Project): Promise<void> {
  const all = services(project);
  compose(project, 'up', '-d', '--wait', ...all.filter((s) => !MIGRATE_STEPS.includes(s)));
  await migrate(project, { ...STEPS, services: () => all });
}

/** The migrate step's services, in order: the framework's SQL, then the project's db/ (docs/database/migrations.md). */
const MIGRATE_STEPS = ['migrate-framework', 'migrate'];

/** What `unobase migrate` does, apart from deciding which (tests give their own). */
export interface MigrateSteps {
  /** The project's services: Docker Compose lists them, so only when it runs the migrations. */
  services: (project: Project) => string[];
  /** A Docker Compose command on the project's services. */
  compose: (project: Project, ...args: string[]) => void;
  /** Flyway's command line, downloaded if it isn't there yet (flyway.ts): its executable. */
  install: () => Promise<string>;
  /** One Flyway run: `flyway migrate` with these settings (environment variables). */
  flyway: (executable: string, settings: Record<string, string>, cwd: string) => void;
  /** One Flyway run in its image (`docker run`), the framework's SQL and the project's db/ mounted. */
  image: (settings: Record<string, string>, mounts: { framework: string; db: string }) => void;
  frameworkSql: () => string;
  /**
   * In the migrated database, `schema.name`: the functions no SQL file creates anymore, and those visitors can still call
   * though no SQL file says `@public` anymore; and a warning for each one nothing calls as it is.
   */
  functions: (settings: Record<string, string>, project: Project, environment: string) => Promise<FunctionsCheck>;
  warn: (line: string) => void;
}

const STEPS: MigrateSteps = {
  services: (project) => services(project),
  compose: (project, ...args) => compose(project, ...args),
  install: () =>
    installFlyway({
      log: (line) => console.error(line),
      progress: progressLine((text) => process.stderr.write(text), process.stderr.isTTY === true, flywayArchive().size),
    }),
  flyway: runFlyway,
  image: runImage,
  functions: checkFunctions,
  warn: (line) => console.error(`unobase: warning: ${line}`),
  frameworkSql: () => frameworkSql(),
};

/**
 * `unobase migrate`: applies the framework's SQL, then the project's db/, with Flyway, as the environment's
 * migrate.runner says (docs/database/migrations.md), at the database of the environment UB_ENV names: download,
 * Flyway's command line, downloaded once for the machine; docker, its image: the migrate services of compose.yaml
 * locally, else the image run with the same settings as the command line's (Linux on arm64, which has no download).
 */
export async function migrate(project: Project, steps: MigrateSteps = STEPS): Promise<void> {
  const { environment, settings } = migrationEnvironment(project);
  const runner = settings['migrate.runner'];
  if (!runner) {
    const place = environmentPlace(project.config, environment, (file) => join(project.unobase, file));
    throw new CliError(
      `migrate.runner is not set for ${environment}: docker or download, how unobase migrate runs Flyway, in ${place} (docs/database/migrations.md)`,
    );
  }
  if (runner === 'docker' && environment === 'local') {
    const all = steps.services(project);
    for (const step of MIGRATE_STEPS.filter((s) => all.includes(s))) steps.compose(project, 'run', '--rm', '--no-deps', step);
  } else if (runner === 'docker') {
    // The folders as the container sees them, mounted read-only.
    const mounts = { framework: steps.frameworkSql(), db: project.db };
    for (const run of flywayRuns(project, '/framework', '/db')) steps.image(run, mounts);
  } else if (runner === 'download') {
    const runs = flywayRuns(project, steps.frameworkSql());
    const executable = await steps.install();
    for (const run of runs) steps.flyway(executable, run, project.dir);
  } else {
    throw new CliError(`migrate.runner must be docker or download, got: ${runner}`);
  }
  // A function whose file was deleted stays in the database until a migration drops it: exposed, if in fn.
  const { withoutFile, stillPublic, uncalled } = await steps.functions(settings, project, environment);
  for (const name of withoutFile) {
    const where = name.startsWith('fn.') ? 'still exposed at /api/rpc' : 'still in the database';
    steps.warn(
      `${name}: no SQL file creates this function anymore, ${where}: drop it in a migration (docs/database/database-structure.md#removing-a-function)`,
    );
  }
  for (const name of stillPublic) {
    steps.warn(
      `${name}: visitors can still call it: no SQL file says @public anymore, but its comment in the database does: write the comment again without it (docs/get-started/backend.md#who-may-call-public)`,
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
  const [{ functionsWithoutFile, stillPublicFunctions, uncalledFunctions }, { default: postgres }] = await Promise.all([
    import('@unobase/core/internal'),
    import('postgres'),
  ]);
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
  try {
    // Names only (text): the backend's value types, which core's Sql carries, don't matter here.
    const db = sql as unknown as Parameters<typeof functionsWithoutFile>[0];
    return {
      withoutFile: await functionsWithoutFile(db, project.db, environment, frameworkSql()),
      stillPublic: await stillPublicFunctions(db, project.db, environment),
      uncalled: await uncalledFunctions(db),
    };
  } catch (e) {
    console.error(`unobase: warning: the database's functions were not checked: ${(e as Error).message}`);
    return { withoutFile: [], stillPublic: [], uncalled: [] };
  } finally {
    await sql.end();
  }
}

/**
 * TLS to the database as db.ssl says, the backend's (docs/deploy/hosted-postgres.md): verify-full checks the server's
 * certificate with Java's own list of authorities (the command line's runtime has it), not a root.crt of this machine.
 */
const JDBC_SSL: Record<string, string> = {
  disable: 'sslmode=disable',
  require: 'sslmode=require',
  'verify-full': 'sslmode=verify-full&sslfactory=org.postgresql.ssl.DefaultJavaSSLFactory',
};

/**
 * The two Flyway runs of `unobase migrate`, as the Flyway command line's settings (environment variables): the same as
 * the migrate services of compose.yaml, with the database of the environment UB_ENV names (local by default), as its
 * backend gets it: the files' settings, their `${…}` from this machine's variables.
 */
export function flywayRuns(project: Project, frameworkSql: string, db = project.db): Record<string, string>[] {
  const { environment, settings } = migrationEnvironment(project);
  const get = (key: string) => setting(project, key, environment, settings);
  const location = (...parts: string[]) => `filesystem:${join(...parts).replaceAll('\\', '/')}`;
  const shared = {
    FLYWAY_URL: `jdbc:postgresql://${get('db.host')}:${get('db.port')}/${get('db.name')}?${JDBC_SSL[get('db.ssl')] ?? ''}`,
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
 * The environment UB_ENV names (local by default) and its settings, as its backend gets them: the files' settings,
 * their `${…}` from this machine's variables (local: this machine's own, project.env). Another environment's: only
 * what a migration reads, so its job needs the database's secrets, none of the app's (the auth secret, SMTP…).
 */
function migrationEnvironment(project: Project): { environment: string; settings: Record<string, string> } {
  const environment = process.env['UB_ENV'] || 'local';
  if (!(ENVIRONMENTS as readonly string[]).includes(environment)) {
    // As the backend: the project's own environment needs its seeds folder (docs/get-started/configuration.md).
    if (!ENVIRONMENT_NAME.test(environment) || !existsSync(join(project.db, 'seeds', environment))) {
      throw new CliError(`UB_ENV=${environment}: no ${inFolder(project, 'db', 'seeds', environment)}/ folder`);
    }
  }
  if (environment === 'local') return { environment, settings: project.env };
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
  return { environment, settings };
}

/** The seeds the environment runs: shared/, then its own; none in production (docs/database/database-structure.md, "Seeds"). */
export function seedFolders(environment: string): string[] {
  return environment === 'production' ? [] : ['seeds/shared', `seeds/${environment}`];
}

/**
 * `docker run`'s arguments for one Flyway run in its image: the folders read-only, the settings by name (their values
 * from the environment). On Linux the machine's network, so a db.host of localhost (PostgreSQL on the same VM, an SSH
 * tunnel) is the machine's; Docker Desktop (Windows, macOS) keeps its own, where the machine is host.docker.internal.
 */
export function imageArgs(
  settings: Record<string, string>,
  mounts: { framework: string; db: string },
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
    ...Object.keys(settings).flatMap((name) => ['-e', name]),
    FLYWAY_IMAGE,
    'migrate',
  ];
}

/**
 * One Flyway run of migrate.runner: docker outside the local environment, in its image: the settings passed by name
 * (`-e NAME`, their values from this process: no password on the command line), none of this shell's FLYWAY_*.
 */
function runImage(settings: Record<string, string>, mounts: { framework: string; db: string }): void {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('FLYWAY_')));
  const result = spawnSync('docker', imageArgs(settings, mounts), { stdio: 'inherit', env: { ...env, ...settings } });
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
function runFlyway(executable: string, settings: Record<string, string>, cwd: string): void {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('FLYWAY_')));
  // On Windows the command is flyway.cmd, a batch file: run by cmd.exe, its path quoted (spaces in the user's folder),
  // the line as written (/s keeps the inner quotes); the arguments are fixed.
  const windows = process.platform === 'win32';
  const result = spawnSync(
    windows ? (process.env['ComSpec'] ?? 'cmd.exe') : executable,
    windows ? ['/d', '/s', '/c', `""${executable}" migrate"`] : ['migrate'],
    { cwd, stdio: 'inherit', env: { ...env, ...settings }, windowsVerbatimArguments: windows },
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

/** The project's services (without a profile). */
const services = (project: Project) => composeList(project, '--services');

/** A list from `docker compose config`: the services (`--services`), the profiles (`--profiles`). */
function composeList(project: Project, what: '--services' | '--profiles'): string[] {
  const command = composeCommand(project, frameworkSql());
  const listed = spawnSync('docker', [...command.args, 'config', what], {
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
  return listed.stdout.split(/\r?\n/).filter((s) => s !== '');
}

/** Every profile of the project's own services (the demo's Keycloak): down stops them too. */
const everyProfile = (project: Project) => composeList(project, '--profiles').flatMap((p) => ['--profile', p]);

/** `unobase down`: stops every service; the data stays. */
export const down = (project: Project) => compose(project, ...everyProfile(project), 'down');

/** `unobase db-reset`: stops every service and deletes the data (database and storage volumes). */
export const dbReset = (project: Project) => compose(project, ...everyProfile(project), 'down', '-v');

/**
 * `unobase config [--env <name>]`: an environment's settings, as unobase.yaml gives them (`${…}` as written), and the
 * variables its deployment provides (docs/deploy/README.md). Each environment, local too, must have what the backend and
 * the migrations require, written or as `${…}`: else a CliError naming what is missing.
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
  const missing = missingSettings(variables);
  if (missing.length > 0) {
    const place = environmentPlace(project.config, name, (written) => inFolder(project, written));
    throw new CliError(`${place}: ${missing.join(', ')} required, written or as \${NAME}`);
  }
  const settings = Object.fromEntries(
    Object.entries(variables)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  const provided = placeholders(project.config, name);
  if (format === 'json') {
    return JSON.stringify({ environment: name, file, settings, variables: provided }, null, 2) + '\n';
  }
  const width = Math.max(0, ...Object.keys(settings).map((k) => k.length));
  const lines = [
    `${name} (${file}):`,
    ...Object.entries(settings).map(([key, value]) => `  ${key.padEnd(width)}  ${value}`),
  ];
  if (name !== 'local') {
    const names = provided.map((p) => (p.default === undefined ? p.name : `${p.name} (default ${p.default})`));
    lines.push('', `Its deployment provides: UB_ENV=${name}${names.length ? `, ${names.join(', ')}` : ''}.`);
  }
  return lines.join('\n') + '\n';
}

export interface TypesOptions {
  out?: string;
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
  const outs = options.out ? [options.out] : (settings.out ?? []);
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

/** What a backend started here gets: dev mode on. It reads its settings from the project's files itself. */
function projectEnv(): NodeJS.ProcessEnv {
  return { UB_DEV_MODE: 'true', ...process.env };
}

/**
 * `unobase admin`: `up`, then the framework's admin on the project's database, with dev mode on (docs/features/admin.md): the
 * admin backend, which serves the admin frontend at /admin/. In the Unobase repository, framework/apps/admin-backend;
 * elsewhere the project's @unobase/admin-backend, else the one of this version, through the project's package manager
 * (npx, pnpm dlx: nothing to install).
 */
export async function admin(project: Project, repository: string | null): Promise<number> {
  await up(project);
  // Like a project's backend, the admin backend reads a config.yaml, never unobase.yaml: this one, the local
  // environment's settings at the admin's own address (admin-backend).
  const file = adminConfig(project);
  const url = setting(project, 'admin-backend.url');
  const env = projectEnv();
  console.log(`Admin: ${url.replace(/\/$/, '')}/admin/`);
  if (repository) {
    const main = join(repository, 'framework', 'apps', 'admin-backend', 'src', 'main.ts');
    return wait(process.execPath, [main, file], project.dir, env);
  }
  const installed = installedAdmin(project);
  if (installed) return wait(process.execPath, [installed, file], project.dir, env);
  // Through a shell, where npx is npx.cmd on Windows. npx asks before installing: --yes.
  const pm = projectPackageManager(project.dir);
  const run = command(pm, 'execute', [`@unobase/admin-backend@${VERSION}`, JSON.stringify(file)]).replace(
    /^npx /,
    'npx --yes ',
  );
  return wait(run, [], project.dir, env, true);
}

/** This command's version: the admin backend's is the same (they are released together). */
const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string })
  .version;

/** The admin backend's command, when the project has @unobase/admin-backend installed; else null. */
function installedAdmin(project: Project): string | null {
  try {
    const manifest = createRequire(join(project.dir, 'package.json')).resolve('@unobase/admin-backend/package.json');
    const bin = (JSON.parse(readFileSync(manifest, 'utf8')) as { bin: Record<string, string> }).bin;
    return join(dirname(manifest), bin['unobase-admin-backend']!);
  } catch {
    return null;
  }
}

/** Runs a long-lived command until it exits (Ctrl+C stops it); its exit code. */
function wait(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, shell = false): Promise<number> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: 'inherit', shell });
    child.on('error', reject);
    child.on('exit', (code, signal) => resolvePromise(code ?? (signal ? 1 : 0)));
  });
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
