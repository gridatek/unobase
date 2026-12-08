/**
 * A project's settings (docs/configuration.md): `unobase/unobase.yaml` (or `.yml`), committed, the one file to edit.
 * Its name is ours alone, for tools that find projects by it (an Nx plugin).
 *
 * - **local:** the CLI works out what this machine needs from the project's name and port block (the ports, the
 *   database's accounts, the bucket, Mailpit), then adds `settings` and `environments.local.settings`. It writes them
 *   to `unobase/.env` (gitignored, never edited), which the backends (`node --env-file`) and Docker Compose read.
 * - **The other environments** (`environments.<name>`, each with its `db/seeds/<name>/`) get only what is written:
 *   `settings`, then their own. `unobase env --env <name>` prints them for the deployment, and checks that what the
 *   backend requires is there or named in their `secrets`.
 *
 * Secrets are never in the file: environment variables, or the environment's own store.
 *
 * Read with YAML's failsafe schema: every value is a string, as written (no guessing: `08` stays `08`, `no` stays
 * `no`), like the environment variables it becomes.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { parse, parseDocument } from 'yaml';

import { CliError } from './errors.ts';

/** The name `unobase create` writes. */
export const CONFIG_FILE = 'unobase.yaml';
/** The names read: one of them, never both. */
export const CONFIG_FILES = [CONFIG_FILE, 'unobase.yml'];

export interface Environment {
  settings: Record<string, string>;
  /** Settings the environment's own store gives (never in the file). */
  secrets: string[];
}

export interface Config {
  /** The file's name: unobase.yaml or unobase.yml. */
  file: string;
  /** The project's name: Docker Compose's, and the base of the local names (database, accounts, bucket). */
  project: string;
  /** The first port of the project's block of 100 (e.g. 10300): frontend +0, backend +1, PostgreSQL +2… */
  ports: number;
  /** The backend `unobase dev` runs: `backend` by default. */
  backend?: string;
  /** `unobase api-types`: where the TypeScript types go, and their names. */
  apiTypes?: { out?: string; name?: string; endpoints?: string };
  /** Every environment's settings. */
  settings: Record<string, string>;
  /** Each environment's own, by name (`local` included). */
  environments: Record<string, Environment>;
}

const PROJECT_NAME = /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/;
const SETTING_NAME = /^[A-Z][A-Z0-9_]*$/;
export const ENVIRONMENT_NAME = /^[a-z][a-z0-9-]*$/;

/** The file's text as data: every value a string (YAML's failsafe schema). */
export const parseConfig = (text: string): unknown => parse(text, { schema: 'failsafe' });

/** The project's settings file in `unobase`: unobase.yaml or unobase.yml (a CliError if none, or both). */
export function configFile(unobase: string): string {
  const found = CONFIG_FILES.filter((name) => existsSync(join(unobase, name)));
  if (found.length > 1) {
    throw new CliError(`${unobase} has both ${found.join(' and ')}: keep one, the project's settings.`);
  }
  if (found.length === 0) {
    throw new CliError(
      `${join(unobase, CONFIG_FILE)} is missing: the project's settings (docs/configuration.md). ` +
        'A project made before 0.6 has unobase/.env.example instead: unobase create writes the new file.',
    );
  }
  return join(unobase, found[0]!);
}

/** Reads `unobase/unobase.yaml` (or `.yml`); a CliError naming the file and the problem. */
export function readConfig(unobase: string): Config {
  const file = configFile(unobase);
  let data: unknown;
  try {
    data = parseConfig(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new CliError(`${file}: ${(e as Error).message}`);
  }
  return checkConfig(data, file);
}

/** The parsed file, checked: unknown keys are refused, so a typo can't go unnoticed. */
export function checkConfig(data: unknown, file: string): Config {
  const fail: (message: string) => never = (message) => {
    throw new CliError(`${file}: ${message}`);
  };
  if (!isMap(data)) return fail('the settings are a map of keys: project, ports, settings…');
  const known = ['project', 'ports', 'backend', 'api-types', 'settings', 'environments'];
  for (const key of Object.keys(data)) {
    if (!known.includes(key)) fail(`unknown key "${key}" (known: ${known.join(', ')})`);
  }
  const project = data['project'];
  if (typeof project !== 'string' || !PROJECT_NAME.test(project) || project.includes('--')) {
    fail("project must be the project's name: 2 to 32 lowercase letters, digits and single dashes, e.g. project: shop");
  }
  const ports = Number(typeof data['ports'] === 'string' && /^\d+$/.test(data['ports']) ? data['ports'] : NaN);
  if (!(ports % 100 === 0 && ports >= 1100 && ports <= 65400)) {
    fail("ports must be the first port of the project's block of 100, from 1100 to 65400, e.g. ports: 10300");
  }
  const backend = data['backend'];
  if (backend !== undefined && (typeof backend !== 'string' || backend === '')) {
    fail("backend must be the backend's folder, e.g. backend: api-server");
  }
  const apiTypes = data['api-types'];
  if (apiTypes !== undefined) {
    if (!isMap(apiTypes)) fail('api-types must be a map: out, name, endpoints');
    for (const [key, value] of Object.entries(apiTypes as object)) {
      if (!['out', 'name', 'endpoints'].includes(key)) fail(`api-types: unknown key "${key}" (out, name, endpoints)`);
      if (typeof value !== 'string') fail(`api-types.${key} must be a string`);
    }
  }
  const environments: Record<string, Environment> = {};
  const listed = data['environments'] ?? {};
  if (!isMap(listed)) fail('environments must be a map: one key per environment');
  for (const [name, value] of Object.entries(listed as object)) {
    if (!ENVIRONMENT_NAME.test(name) || name === 'shared') {
      fail(`environments.${name}: an environment is named like its db/seeds/<name>/ folder (not shared)`);
    }
    const entry = empty(value) ? {} : value;
    if (!isMap(entry)) fail(`environments.${name} must be a map: settings, secrets`);
    for (const key of Object.keys(entry as object)) {
      if (!['settings', 'secrets'].includes(key))
        fail(`environments.${name}: unknown key "${key}" (settings, secrets)`);
    }
    const { settings, secrets: listedSecrets } = entry as { settings?: unknown; secrets?: unknown };
    const secrets = empty(listedSecrets) ? [] : listedSecrets;
    if (!Array.isArray(secrets) || secrets.some((s) => typeof s !== 'string' || !SETTING_NAME.test(s))) {
      fail(`environments.${name}.secrets must be a list of setting names, e.g. secrets: [UB_AUTH_SECRET]`);
    }
    if (name === 'local' && secrets.length > 0) {
      fail('environments.local has no secrets: set them as environment variables on this machine');
    }
    const own = settingsMap(settings, `environments.${name}.settings`, fail);
    for (const secret of secrets as string[]) {
      if (secret in own) fail(`environments.${name}: ${secret} is a secret, so not in the file`);
    }
    environments[name] = { settings: own, secrets: [...(secrets as string[])] };
  }
  return {
    file: basename(file),
    project: project as string,
    ports,
    ...(backend ? { backend: backend as string } : {}),
    ...(apiTypes ? { apiTypes: { ...(apiTypes as Config['apiTypes']) } } : {}),
    settings: settingsMap(data['settings'], 'settings', fail),
    environments,
  };
}

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A key with nothing after it (`settings:` with only comments under it). */
const empty = (value: unknown) => value === undefined || value === null || value === '';

/** Settings as the backend reads them: strings, as written; lists comma-separated. */
function settingsMap(value: unknown, where: string, fail: (message: string) => never): Record<string, string> {
  if (empty(value)) return {};
  if (!isMap(value)) return fail(`${where} must be a map of settings, e.g. UB_STORAGE_TYPE: s3`);
  const settings: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!SETTING_NAME.test(key)) fail(`${where}: "${key}" is not a setting's name (e.g. UB_STORAGE_TYPE)`);
    const one = (v: unknown): string =>
      typeof v === 'string' ? v : v === null ? '' : fail(`${where}.${key}: a value or a list of values`);
    const text = Array.isArray(raw) ? raw.map(one).join(',') : one(raw);
    if (/[\r\n]/.test(text)) fail(`${where}.${key}: one line only`);
    settings[key] = text;
  }
  return settings;
}

const pascal = (name: string) => name.replace(/(^|-)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase());

/**
 * What the project needs on this machine, from its name and port block: the services' ports and accounts (Docker
 * Compose reads them too), and the backend reaching them. Local values only, never for another environment.
 */
export function localDefaults(config: Config): Record<string, string> {
  const id = config.project.replaceAll('-', '_');
  const port = (offset: number) => String(config.ports + offset);
  const frontend = `http://localhost:${port(0)}`;
  return {
    UB_PROJECT_NAME: config.project,
    UB_ENV: 'local',
    UB_FRONTEND_PORT: port(0),
    UB_BACKEND_PORT: port(1),
    UB_DB_PORT: port(2),
    UB_DB_NAME: id,
    UB_DB_MIGRATION_USER: `${id}_owner`,
    UB_DB_MIGRATION_PASSWORD: `${id}_owner_local`,
    UB_DB_APP_USER: `${id}_app`,
    UB_DB_APP_PASSWORD: `${id}_app_local`,
    UB_APP_URL: frontend,
    UB_CORS_ORIGINS: frontend,
    UB_AUTH_SECRET: `${id}_local_auth_secret_not_for_production`,
    // Plain HTTP here, dev mode on or off.
    UB_AUTH_COOKIE_SECURE: 'false',
    // RustFS: used when UB_STORAGE_TYPE is s3.
    UB_S3_PORT: port(3),
    UB_S3_CONSOLE_PORT: port(4),
    UB_S3_ENDPOINT: `http://localhost:${port(3)}`,
    UB_S3_REGION: 'us-east-1',
    UB_S3_BUCKET: config.project,
    UB_S3_ACCESS_KEY: `${id}_s3_local`,
    UB_S3_SECRET_KEY: `${id}_s3_local_secret`,
    UB_S3_CREATE_BUCKET: 'true',
    // Mailpit catches every email.
    UB_MAIL_PORT: port(5),
    UB_SMTP_HOST: 'localhost',
    UB_SMTP_PORT: port(6),
    UB_SMTP_SECURITY: 'none',
    UB_EMAIL_FROM: `${pascal(config.project)} <no-reply@${config.project}.localhost>`,
    UB_KEYCLOAK_PORT: port(7),
  };
}

/**
 * An environment's settings. local: its defaults, `settings`, then its own. Another: `settings`, then its own, and
 * UB_ENV; nothing worked out, so a forgotten setting can't become a local one.
 */
export function environmentSettings(config: Config, name: string): Record<string, string> {
  const own = config.environments[name]?.settings ?? {};
  if (name === 'local') return { ...localDefaults(config), ...config.settings, ...own };
  if (!config.environments[name]) {
    const known = ['local', ...Object.keys(config.environments).filter((e) => e !== 'local')];
    throw new CliError(`No environment "${name}" in unobase/${config.file} (${known.join(', ')})`);
  }
  return { UB_ENV: name, ...config.settings, ...own };
}

/**
 * What the backend and the migrations require that an environment has neither in the file nor in its secrets: the
 * database and its accounts, the frontend's URL, and the auth piece's (its secret, or the login server in external
 * mode). Empty: nothing missing.
 */
export function missingSettings(config: Config, name: string): string[] {
  const settings = environmentSettings(config, name);
  const has = (key: string) => (settings[key] ?? '') !== '' || config.environments[name]?.secrets.includes(key);
  const required = [
    'UB_APP_URL',
    'UB_DB_HOST',
    'UB_DB_NAME',
    'UB_DB_APP_USER',
    'UB_DB_APP_PASSWORD',
    'UB_DB_MIGRATION_USER',
    'UB_DB_MIGRATION_PASSWORD',
    ...(settings['UB_AUTH_MODE'] === 'external'
      ? ['UB_AUTH_ISSUER', 'UB_AUTH_AUDIENCE', 'UB_AUTH_CLIENT_ID']
      : ['UB_AUTH_SECRET']),
    ...(settings['UB_STORAGE_TYPE'] === 's3' ? ['UB_S3_BUCKET'] : []),
    ...(has('UB_SMTP_HOST') ? ['UB_EMAIL_FROM'] : []),
  ];
  return required.filter((key) => !has(key));
}

/**
 * Each environment of the file has its seeds folder, and each seeds folder (but shared/ and local/) its environment:
 * the two lists can't drift apart.
 */
export function checkEnvironments(config: Config, db: string): void {
  const seeds = join(db, 'seeds');
  const folders = existsSync(seeds)
    ? readdirSync(seeds, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
    : [];
  for (const name of Object.keys(config.environments)) {
    if (!folders.includes(name)) {
      throw new CliError(
        `environments.${name} in unobase/${config.file}, but no unobase/db/seeds/${name}/ folder: create it (unobase new seed <name> --env ${name}), or remove the environment`,
      );
    }
  }
  for (const folder of folders) {
    if (folder !== 'shared' && folder !== 'local' && !config.environments[folder]) {
      throw new CliError(
        `unobase/db/seeds/${folder}/ has no environment in unobase/${config.file}: add environments.${folder}, or remove the folder`,
      );
    }
  }
}

/** How the generated `.env` starts: how the CLI knows it may rewrite it. */
const GENERATED = '# Generated by unobase';

/** Settings as a `.env` file that Node (`--env-file`) and Docker Compose (`--env-file`) both read the same way. */
export function toDotenv(settings: Record<string, string>, header: string[] = []): string {
  const lines = Object.entries(settings).map(([key, value]) => `${key}=${dotenvValue(value)}`);
  return [...header, ...lines, ''].join('\n');
}

/** Plain when safe; else in single quotes (no interpolation in either reader), double quotes if it has one. */
function dotenvValue(value: string): string {
  if (/^[^\s#'"`$\\]*(?:[ \t]+[^\s#'"`$\\]+)*$/.test(value)) return value;
  return value.includes("'") ? `"${value.replaceAll('"', '\\"')}"` : `'${value}'`;
}

/**
 * Writes `unobase/.env`, the local environment's settings, when it changed (Node's --watch restarts on a new file).
 * A `.env` the CLI didn't write (a project made before 0.6) is never overwritten: the CliError says what to do.
 */
export function writeLocalEnv(unobase: string, settings: Record<string, string>, from = CONFIG_FILE): string {
  const file = join(unobase, '.env');
  const content = toDotenv(settings, [
    `${GENERATED} from ${from} (the local environment): edit ${from}, not this file.`,
    '# Every unobase command rewrites it (unobase env too). Secrets: environment variables, which win over it.',
    '# docs/configuration.md',
  ]);
  const before = existsSync(file) ? readFileSync(file, 'utf8') : null;
  if (before !== null && !before.startsWith(GENERATED)) {
    throw new CliError(
      `${file} was not made by unobase: since 0.6 it is generated from unobase/${from}. Move what you changed ` +
        `into ${from} (secrets: environment variables), then delete it.`,
    );
  }
  if (before !== content) writeFileSync(file, content);
  return file;
}

/** Sets a top-level key of unobase.yaml (`backend: api-server`), after `ports`, keeping the rest of the file as is. */
export function setTopLevel(unobase: string, key: string, value: string): void {
  const file = configFile(unobase);
  const lines = readFileSync(file, 'utf8').split('\n');
  const line = `${key}: ${value}`;
  const existing = lines.findIndex((l) => l.startsWith(`${key}:`));
  if (existing >= 0) {
    lines[existing] = line;
  } else {
    const ports = lines.findIndex((l) => l.startsWith('ports:'));
    lines.splice(ports + 1, 0, line);
  }
  writeFileSync(file, lines.join('\n'));
}

/** Adds `environments.<name>` to unobase.yaml, for a new seeds folder; its comments stay. */
export function addEnvironment(unobase: string, name: string): void {
  const file = configFile(unobase);
  const doc = parseDocument(readFileSync(file, 'utf8'));
  if (empty(doc.get('environments'))) doc.set('environments', doc.createNode({ [name]: {} }));
  else doc.setIn(['environments', name], doc.createNode({}));
  writeFileSync(file, doc.toString({ lineWidth: 0 }));
}
