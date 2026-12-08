/**
 * A project's configuration (docs/configuration.md): `unobase.yaml` (or `.yml`), in its Unobase folder, committed. Read
 * and checked by @unobase/core's settings, as the backend reads it: one block per environment, nothing shared.
 *
 * The backend reads the file itself (createBackend's `config`). The CLI reads it for what it runs on this machine:
 * Docker Compose and the migrations get the local environment's values (its file, unobase-local.yaml, or `environments.local`; every value written), and `unobase config --env <name>` checks another environment for its deployment.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  CONFIG_FILE,
  CONFIG_FILES,
  ConfigError,
  environmentFile,
  environmentPlace,
  environmentVariables,
  type ProjectFile,
  readProjectFile,
  settingOf,
} from '@unobase/core/settings';
import { parseDocument } from 'yaml';

import { CliError } from './errors.ts';

export { CONFIG_FILE, CONFIG_FILES, ENVIRONMENT_NAME, parseProjectText } from '@unobase/core/settings';

/** The project's configuration, as read. */
export type Config = ProjectFile;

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

/**
 * The local environment's settings, as variables, as the backend gets them: as written, `${…}` from
 * this machine's variables, which win over the file.
 */
export function localSettings(config: Config, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  try {
    const settings = environmentVariables(
      { ...config, environments: { local: {}, ...config.environments } },
      'local',
      env,
    );
    for (const [name, value] of Object.entries(env)) {
      if (value && settingOf(name)) settings[name] = value;
    }
    return settings;
  } catch (e) {
    throw cliError(e);
  }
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

/** The local settings Docker Compose runs the services with (the database and its accounts, RustFS's keys, the ports). */
const COMPOSE_SETTINGS = [
  'UB_DB_NAME',
  'UB_DB_APP_USER',
  'UB_DB_APP_PASSWORD',
  'UB_DB_MIGRATION_USER',
  'UB_DB_MIGRATION_PASSWORD',
  'UB_STORAGE_S3_ACCESS_KEY',
  'UB_STORAGE_S3_SECRET_KEY',
  'UB_DB_PORT',
  'UB_EMAIL_SMTP_PORT',
  'UB_STORAGE_S3_ENDPOINT',
  'UB_SERVICES_S3_CONSOLE',
  'UB_SERVICES_MAILPIT',
  'UB_SERVICES_KEYCLOAK',
];

/**
 * What Docker Compose needs besides the local settings: RustFS's S3 port, its endpoint's. A CliError naming the local
 * settings it runs the services with that the local environment doesn't have.
 */
export function composeSettings(config: Config, settings: Record<string, string>): Record<string, string> {
  const missing = COMPOSE_SETTINGS.filter((variable) => !settings[variable]).map(
    (variable) => settingOf(variable)!.key,
  );
  if (missing.length > 0) {
    throw new CliError(
      `${environmentPlace(config, 'local')}: ${missing.join(', ')} missing: the services on this machine run with them (unobase create writes them)`,
    );
  }
  return { UB_S3_PORT: String(urlPort(settings['UB_STORAGE_S3_ENDPOINT'])) };
}

/**
 * Each environment of the file (but local) has its seeds folder, and each seeds folder (but shared/ and local/) its
 * environment:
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
    if (name !== 'local' && !folders.includes(name)) {
      throw new CliError(
        `${environmentPlace(config, name)}, but no db/seeds/${name}/ folder next to it: create it (unobase new seed <name> --env ${name}), or remove the environment`,
      );
    }
  }
  for (const folder of folders) {
    // With the app's settings in unobase.yaml, a seeds folder's environment runs with them: no file of its own needed.
    const app = Object.keys(config.settings).length > 0;
    if (folder !== 'shared' && folder !== 'local' && !app && !config.environments[folder]) {
      throw new CliError(
        `db/seeds/${folder}/ has no environment: write the app's settings in ${config.file}, or add ${environmentFile(folder)}, or remove the folder`,
      );
    }
  }
}

/** Sets a top-level key of unobase.yaml (`backend: api-server`), after `project`, keeping the rest of the file as is. */
export function setTopLevel(unobase: string, key: string, value: string): void {
  const file = configFile(unobase);
  const lines = readFileSync(file, 'utf8').split('\n');
  const line = `${key}: ${value}`;
  const existing = lines.findIndex((l) => l.startsWith(`${key}:`));
  if (existing >= 0) {
    lines[existing] = line;
  } else {
    const project = lines.findIndex((l) => l.startsWith('project:'));
    lines.splice(project + 1, 0, line);
  }
  writeFileSync(file, lines.join('\n'));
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
      `# The ${name} environment (docs/configuration.md): what differs from unobase.yaml's settings there.`,
      `# Its seeds: db/seeds/${name}/.`,
    ];
    writeFileSync(own, lines.join('\n') + '\n', { flag: 'wx' });
    return own;
  }
  doc.setIn(['environments', name], doc.createNode({}));
  writeFileSync(file, doc.toString({ lineWidth: 0 }));
  return file;
}
