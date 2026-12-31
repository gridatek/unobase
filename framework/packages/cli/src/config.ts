/**
 * A project's configuration (docs/get-started/configuration.md): `unobase.yaml` (or `.yml`), in its Unobase folder, committed. Read
 * and checked by @unobase/core's settings, as the backend reads it: one block per environment, nothing shared.
 *
 * The backend reads the file itself (createUnobase's `config`). The CLI reads it for what it runs on this machine:
 * Docker Compose and the migrations get the local environment's values (its file, unobase-local.yaml, or `environments.local`; every value written), and `unobase config --env <name>` checks another environment for its deployment.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  CONFIG_FILE,
  CONFIG_FILES,
  ConfigError,
  DOCS,
  environmentFile,
  environmentPlace,
  environmentSettings,
  type ProjectFile,
  readApps,
  readProjectFile,
} from '@unobase/core/settings';
import { parseDocument } from 'yaml';

import { CliError } from './errors.ts';

export { CONFIG_FILES, parseProjectText } from '@unobase/core/settings';

/** The project's configuration, as read. */
export type Config = ProjectFile;

/** The project's settings file in `unobase`: unobase.yaml or unobase.yml (a CliError if none, or both). */
function configFile(unobase: string): string {
  const found = CONFIG_FILES.filter((name) => existsSync(join(unobase, name)));
  if (found.length > 1) {
    throw new CliError(`${unobase} has both ${found.join(' and ')}: keep one, the project's settings.`);
  }
  if (found.length === 0) {
    throw new CliError(`${join(unobase, CONFIG_FILE)} is missing: the project's settings (${DOCS}/get-started/configuration.md).`);
  }
  return join(unobase, found[0]!);
}

/** Core's problems, as the CLI says them. */
export function cliError(e: unknown): unknown {
  return e instanceof ConfigError ? new CliError(e.problems.join('\n  ')) : e;
}

/** Reads `unobase.yaml` (or `.yml`) in the Unobase folder; a CliError naming the file and the problems. */
export function readConfig(unobase: string): Config {
  try {
    return readProjectFile(configFile(unobase));
  } catch (e) {
    throw cliError(e);
  }
}

/** The project's apps, from an environment's settings; a CliError naming the file and what is wrong with them. */
export function projectApps(settings: Record<string, string>, place: string): ReturnType<typeof readApps> {
  const problems: string[] = [];
  const apps = readApps(settings, problems);
  if (problems.length > 0) throw new CliError(`${place}: ${problems.join('\n  ')}`);
  return apps;
}

/**
 * The local environment's settings, as variables, as the backend gets them: as written in the files, `${…}` from this
 * machine's variables.
 */
export function localSettings(config: Config, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  try {
    const settings = environmentSettings(
      { ...config, environments: { local: {}, ...config.environments } },
      'local',
      env,
    );
    return settings;
  } catch (e) {
    throw cliError(e);
  }
}

/**
 * A deployment's settings: none still with an address of `unobase init`'s or of the documentation (example.com is nobody's:
 * RFC 2606). A CliError naming each; `keys`: only these.
 */
export function checkAddresses(settings: Record<string, string>, place: string, keys = Object.keys(settings)): void {
  const examples = keys.filter((key) => !/^(apps\.[^.]+\.)?email\.(built-in|custom)\./.test(key) && /\bexample\.(com|org|net)\b/i.test(settings[key] ?? ''));
  if (examples.length === 0) return;
  throw new CliError(
    `${place}: still an example's address, write yours:\n${examples.map((key) => `  ${key}: ${settings[key]}`).join('\n')}`,
  );
}

/** The port of a local URL (`http://localhost:10303` → 10303), or undefined. */
export function urlPort(url: string | undefined): number | undefined {
  if (!url) return undefined;
  try {
    const { port, protocol } = new URL(url);
    return port ? Number(port) : protocol === 'https:' ? 443 : 80;
  } catch {
    return undefined;
  }
}

/**
 * The local settings Docker Compose runs the services with (the database and its accounts, RustFS's keys, the ports),
 * as compose.yaml's own variables: that file's names, never a setting's (settings are by key).
 */
const COMPOSE_VARIABLES: Record<string, string> = {
  UB_DB_NAME: 'db.name',
  UB_DB_APP_USER: 'db.app-user',
  UB_DB_APP_PASSWORD: 'db.app-password',
  UB_DB_MIGRATION_USER: 'db.migration-user',
  UB_DB_MIGRATION_PASSWORD: 'db.migration-password',
  UB_STORAGE_S3_ACCESS_KEY: 'storage.s3.access-key',
  UB_STORAGE_S3_SECRET_KEY: 'storage.s3.secret-key',
  UB_DB_PORT: 'db.port',
  UB_SERVICES_S3_CONSOLE: 'services.s3-console',
  UB_SERVICES_MAILPIT: 'services.mailpit',
  UB_SERVICES_MAILPIT_SMTP: 'services.mailpit-smtp',
  UB_SERVICES_KEYCLOAK: 'services.keycloak',
};

/** Not one of compose.yaml's variables: RustFS's S3 port comes from it. */
const S3_ENDPOINT = 'storage.s3.endpoint';

/**
 * compose.yaml's variables, from the local settings (by key), with RustFS's S3 port (its endpoint's). A CliError
 * naming the local settings it runs the services with that the local environment doesn't have.
 */
export function composeSettings(config: Config, settings: Record<string, string>): Record<string, string> {
  const missing = [...Object.values(COMPOSE_VARIABLES), S3_ENDPOINT].filter((key) => !settings[key]);
  if (missing.length > 0) {
    throw new CliError(
      `${environmentPlace(config, 'local')}: ${missing.join(', ')} missing: the services on this machine run with them (unobase init writes them)`,
    );
  }
  const variables = Object.fromEntries(
    Object.entries(COMPOSE_VARIABLES).map(([variable, key]) => [variable, settings[key]!]),
  );
  return { ...variables, UB_S3_PORT: String(urlPort(settings[S3_ENDPOINT])) };
}

/**
 * Each environment of the file (but local and production) has its seeds folder, and each seeds folder (but shared/ and
 * local/) its environment: the two lists can't drift apart. Seeds never run in production: a seeds/production/ folder
 * with SQL files is refused (docs/database/database-structure.md, "Seeds").
 */
export function checkEnvironments(config: Config, db: string): void {
  const seeds = join(db, 'seeds');
  const folders = existsSync(seeds)
    ? readdirSync(seeds, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
    : [];
  for (const name of Object.keys(config.environments)) {
    if (name !== 'local' && name !== 'production' && !folders.includes(name)) {
      throw new CliError(
        `${environmentPlace(config, name)}, but no db/seeds/${name}/ folder next to it: create it (unobase new seed <name> --env ${name}), or remove the environment`,
      );
    }
  }
  if (folders.includes('production')) {
    const files = readdirSync(join(seeds, 'production')).filter((f) => f.endsWith('.sql'));
    if (files.length > 0) {
      throw new CliError(
        `db/seeds/production/ has seeds (${files.join(', ')}), but seeds never run in production: put the data production needs in a migration (unobase new migration <name>), or move the files to seeds/shared/ for the other environments`,
      );
    }
  }
  for (const folder of folders) {
    if (folder === 'production') continue;
    // With the app's settings in unobase.yaml, a seeds folder's environment runs with them: no file of its own needed.
    const app = Object.keys(config.settings).length > 0;
    if (folder !== 'shared' && folder !== 'local' && !app && !config.environments[folder]) {
      throw new CliError(
        `db/seeds/${folder}/ has no environment: write the app's settings in ${config.file}, or add ${environmentFile(folder)}, or remove the folder`,
      );
    }
  }
}

/**
 * Adds an environment, for a new seeds folder, where the project writes them: its own file (unobase-<name>.yaml), or
 * `environments.<name>` in unobase.yaml if the environments are there (its comments stay). Returns the file written.
 */
export function addEnvironment(unobase: string, name: string): string {
  const file = configFile(unobase);
  const text = readFileSync(file, 'utf8');
  const doc = parseDocument(text);
  const listed = doc.get('environments');
  if (listed === undefined || listed === null || listed === '') {
    const own = join(unobase, environmentFile(name));
    // The editor's schema from where unobase.yaml has its own: the environment files'.
    const schema = text.match(/^# yaml-language-server: \$schema=(.*)config\.schema\.json$/m);
    const lines = [
      ...(schema ? [`# yaml-language-server: $schema=${schema[1]}environment.schema.json`] : []),
      `# The ${name} environment (${DOCS}/get-started/configuration.md): what differs from unobase.yaml's settings there.`,
      `# Its seeds: db/seeds/${name}/.`,
    ];
    writeFileSync(own, lines.join('\n') + '\n', { flag: 'wx' });
    return own;
  }
  doc.setIn(['environments', name], doc.createNode({}));
  writeFileSync(file, doc.toString({ lineWidth: 0 }));
  return file;
}
