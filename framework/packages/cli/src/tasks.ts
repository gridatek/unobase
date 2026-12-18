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
} from '@unobase/core/settings';

import { adminConfig, apiTypesConfig, apiTypesConfigPath, dbTypesConfig, dbTypesConfigPath } from './backend-config.ts';
import { cliError, composeSettings } from './config.ts';
import { ENVIRONMENT_NAME, ENVIRONMENTS } from './files.ts';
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
export function up(project: Project): void {
  const all = services(project);
  compose(project, 'up', '-d', '--wait', ...all.filter((s) => !MIGRATE_STEPS.includes(s)));
  migrate(project, all);
}

/** The migrate step's services, in order: the framework's SQL, then the project's db/ (docs/database/migrations.md). */
const MIGRATE_STEPS = ['migrate-framework', 'migrate'];

/** `unobase migrate`: applies the framework's SQL, then the project's db/, with Flyway (docs/database/migrations.md). */
export function migrate(project: Project, all = services(project)): void {
  for (const step of MIGRATE_STEPS.filter((s) => all.includes(s))) {
    compose(project, 'run', '--rm', '--no-deps', step);
  }
}

/**
 * The two Flyway runs of `unobase migrate`, as the Flyway command line's settings (environment variables): the same as
 * the migrate services of compose.yaml, with the database of the environment UB_ENV names (local by default), as its
 * backend gets it: the files' settings, their `${…}` from this machine's variables.
 */
export function flywayRuns(project: Project, frameworkSql: string): Record<string, string>[] {
  const environment = process.env['UB_ENV'] || 'local';
  if (!(ENVIRONMENTS as readonly string[]).includes(environment)) {
    // As the backend: the project's own environment needs its seeds folder (docs/get-started/configuration.md).
    if (!ENVIRONMENT_NAME.test(environment) || !existsSync(join(project.db, 'seeds', environment))) {
      throw new CliError(`UB_ENV=${environment}: no ${inFolder(project, 'db', 'seeds', environment)}/ folder`);
    }
  }
  let settings = project.env;
  if (environment !== 'local') {
    try {
      settings = environmentSettings(project.config, environment, process.env);
    } catch (e) {
      throw cliError(e);
    }
  }
  const get = (key: string) => setting(project, key, environment, settings);
  const location = (...parts: string[]) => `filesystem:${join(...parts).replaceAll('\\', '/')}`;
  const shared = {
    FLYWAY_URL: `jdbc:postgresql://${get('db.host')}:${get('db.port')}/${get('db.name')}`,
    FLYWAY_USER: get('db.migration-user'),
    FLYWAY_PASSWORD: get('db.migration-password'),
    FLYWAY_CREATE_SCHEMAS: 'true',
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
      FLYWAY_DEFAULT_SCHEMA: 'ub_flyway',
      FLYWAY_SCHEMAS: 'ub_flyway',
      FLYWAY_TABLE: 'schema_history',
    },
    {
      ...shared,
      FLYWAY_LOCATIONS: [
        callbacks,
        ...['migrations', 'functions', 'policies', ...seedFolders(environment)].map((f) =>
          location(project.db, f),
        ),
      ].join(','),
      FLYWAY_DEFAULT_SCHEMA: 'protected',
      FLYWAY_SCHEMAS: 'protected',
    },
  ];
}

/** The seeds the environment runs: shared/, then its own; none in production (docs/database/database-structure.md, "Seeds"). */
export function seedFolders(environment: string): string[] {
  return environment === 'production' ? [] : ['seeds/shared', `seeds/${environment}`];
}

/**
 * `unobase migrate --flyway`: the same two runs with the Flyway command line (`flyway` on the PATH) instead of Docker,
 * for a machine or a CI job without Docker (docs/database/migrations.md, "Without Docker").
 */
export function migrateWithFlyway(project: Project): void {
  const runs = flywayRuns(project, frameworkSql());
  // Windows runs it through the shell, where a missing command is only an exit code: look for it first.
  if (process.platform === 'win32' && spawnSync('where', ['flyway'], { stdio: 'ignore' }).status !== 0) {
    throw new CliError(MISSING_FLYWAY);
  }
  for (const settings of runs) {
    // Only these settings: none of this shell's FLYWAY_* variables (one run's history table would leak into the other).
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('FLYWAY_')));
    // On Windows the command is flyway.cmd, which Node runs only through the shell; the arguments are fixed.
    const result = spawnSync('flyway', ['migrate'], {
      cwd: project.dir,
      stdio: 'inherit',
      env: { ...env, ...settings },
      shell: process.platform === 'win32',
    });
    if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') throw new CliError(MISSING_FLYWAY);
    if (result.error) throw new CliError(`flyway: ${result.error.message}`);
    if (result.status !== 0) throw new CliError(`flyway migrate failed (exit code ${result.status ?? result.signal})`);
  }
}

const MISSING_FLYWAY =
  'flyway is not installed, or not on the PATH: https://github.com/flyway/flyway/releases (docs/database/migrations.md, "Without Docker")';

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

export interface ApiTypesOptions {
  out?: string;
  name?: string;
  endpoints?: string;
  spec?: string;
  check?: boolean;
}

/**
 * `unobase api-types`: the TypeScript types of the project's SQL functions, from its local database, and of its own
 * endpoints (the backend's openapi.yaml), for the client (docs/database/openapi.md). Settings: flags, else unobase.yaml's api-types.
 */
export function apiTypes(project: Project, options: ApiTypesOptions): void {
  const { args, cwd, env } = apiTypesCommand(project, options);
  apiTypesConfig(project);
  const result = spawnSync(process.execPath, args, { cwd, stdio: 'inherit', env });
  if (result.status !== 0) {
    throw new CliError(`unobase api-types failed${options.check ? '' : ' (is the database up? unobase up)'}`);
  }
}

/**
 * What `unobase api-types` runs: the script, its arguments, its folder and its variables. Every path, the flags' and
 * unobase.yaml's, is from the Unobase folder, where the command runs (and unobase.yaml is).
 */
export function apiTypesCommand(
  project: Project,
  options: ApiTypesOptions,
): { args: string[]; cwd: string; env: NodeJS.ProcessEnv } {
  const settings = project.config.apiTypes ?? {};
  const out = options.out ?? settings.out;
  const name = options.name ?? settings.name;
  const endpoints = options.endpoints ?? settings.endpoints;
  const spec = options.spec ?? settings.spec;
  if (endpoints && !spec) {
    throw new CliError(
      `--endpoints needs the backend's spec: --spec <openapi.yaml>, or api-types.spec in ${inFolder(project, project.config.file)}`,
    );
  }
  if (!out || !name) {
    throw new CliError(
      'Where should the types go? Pass --out <file.ts> --name <TypeName> (and --endpoints <TypeName> --spec <openapi.yaml> for ' +
        `your backend's endpoints), or set them in ${inFolder(project, project.config.file)}: api-types: { out, name, endpoints, spec }`,
    );
  }
  // The TypeScript source in this repository, the compiled script in the npm package (Node runs no .ts from node_modules).
  const openapi = installedPackage('openapi');
  const source = join(openapi, 'src', 'cli', 'api-types.ts');
  const script = existsSync(source) ? source : join(openapi, 'dist', 'cli', 'api-types.js');
  // --out as written: the script reads it from its folder, the Unobase folder, and shows it so.
  // Its settings, as a backend's: the config.yaml apiTypes writes, the local ones (its database).
  const args = [script, '--config', apiTypesConfigPath(project), '--out', out, '--name', name, '--command', 'unobase api-types'];
  if (endpoints) args.push('--endpoints', endpoints);
  // Your backend's spec, for its endpoints' types.
  if (spec) args.push('--spec', resolve(project.unobase, spec));
  if (options.check) args.push('--check');
  return {
    args,
    cwd: project.unobase,
    // ${…} from this machine's variables, as a backend's.
    env: process.env,
  };
}

export interface DbTypesOptions {
  out?: string;
  check?: boolean;
}

/**
 * `unobase db-types`: the backend's TypeScript types of the project's tables, views, composite types and enums, from its
 * local database (docs/get-started/backend.md). Settings: the flag, else unobase.yaml's db-types.
 */
export function dbTypes(project: Project, options: DbTypesOptions): void {
  const { args, cwd, env } = dbTypesCommand(project, options);
  dbTypesConfig(project);
  const result = spawnSync(process.execPath, args, { cwd, stdio: 'inherit', env });
  if (result.status !== 0) {
    throw new CliError(`unobase db-types failed${options.check ? '' : ' (is the database up? unobase up)'}`);
  }
}

/** What `unobase db-types` runs: the script, its arguments (paths from the Unobase folder), its folder and variables. */
export function dbTypesCommand(project: Project, options: DbTypesOptions): { args: string[]; cwd: string; env: NodeJS.ProcessEnv } {
  const out = options.out ?? project.config.dbTypes?.out;
  if (!out) {
    throw new CliError(
      `Where should the types go? Pass --out <file.ts>, or set it in ${inFolder(project, project.config.file)}: db-types: { out }`,
    );
  }
  const openapi = installedPackage('openapi');
  const source = join(openapi, 'src', 'cli', 'db-types.ts');
  const script = existsSync(source) ? source : join(openapi, 'dist', 'cli', 'db-types.js');
  const args = [script, '--config', dbTypesConfigPath(project), '--out', out, '--command', 'unobase db-types'];
  if (options.check) args.push('--check');
  return { args, cwd: project.unobase, env: process.env };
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
  up(project);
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
