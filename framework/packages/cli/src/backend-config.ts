/**
 * `unobase backend-config` (docs/get-started/cli.md): the backend's config.yaml, which it reads
 * (`createBackend()` finds it one folder above its main script; `config` names another), written in the environment's `backend.config-dir`, from the Unobase
 * folder. One environment's settings as unobase.yaml writes them, its own file's over them: `${…}` kept, the backend
 * fills them in at startup, so no secret is written. UB_ENV and UB_DEV_MODE stay the backend's variables.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { stringify } from 'yaml';

import {
  environmentPlace,
  environmentSettings,
  resolvePlaceholders,
  SETTINGS,
} from '@unobase/core/settings';

import { cliError } from './config.ts';
import { CliError, inFolder, type Project } from './project.ts';

/** Not the backend's: where the CLI writes the apps' files, what only the frontend's config.json has, the admin's. */
const CLI_KEYS = new Set([
  'frontend.config-dir',
  'frontend.auth-client-id',
  'backend.config-dir',
  'admin-frontend.config-dir',
  'admin-backend.url',
  'admin-backend.port',
  'admin-backend.config-dir',
]);

/** Writes the environment's config.yaml; returns its path. */
export function backendConfig(project: Project, name = 'local', env: NodeJS.ProcessEnv = process.env): string {
  const variables = settings(project, name);
  const place = environmentPlace(project.config, name, (written) => inFolder(project, written));
  const written = variables['backend.config-dir'];
  if (!written) {
    throw new CliError(
      `backend.config-dir is not set for ${name}: where the backend's config.yaml goes, from the Unobase folder. ` +
        `In ${place}:\n  backend:\n    config-dir: ../backend`,
    );
  }
  const dir = resolvePlaceholders(written, env);
  if (dir.missing.length > 0) {
    throw new CliError(`backend.config-dir: \${${dir.missing[0]}} is not set (${place})`);
  }
  const out = resolve(project.unobase, dir.value, 'config.yaml');
  const comment =
    name === 'local'
      ? '# ${…} come from the variables the backend starts with.'
      : `# Start the backend with UB_ENV=${name}; \${…} come from its variables.`;
  return write(project, variables, out, [
    `# Written by unobase backend-config from ${inFolder(project, project.config.file)} (${name}): the backend's settings,`,
    "# read by createBackend (one folder above the backend's src/main.ts). Change unobase.yaml or its environment's file, then write it again.",
    comment,
  ]);
}

/**
 * The admin backend's config.yaml (`unobase admin`, `unobase backend-config --admin`), when the admin runs apart from
 * the backend: the framework's, or a backend of the builder's (docs/features/admin.md). The environment's settings, on
 * the project's database, at the admin's own address (admin-backend.url and port as backend.url and port), in
 * admin-backend.config-dir, else data/admin/ of the Unobase folder. Returns its path.
 */
export function adminConfig(project: Project, name = 'local', env: NodeJS.ProcessEnv = process.env): string {
  const variables = settings(project, name);
  const place = environmentPlace(project.config, name, (written) => inFolder(project, written));
  for (const key of ['admin-backend.url', 'admin-backend.port']) {
    if (variables[key]) continue;
    throw new CliError(
      `${key} is not set for ${name}: where the admin runs apart from the backend. In ${place}:\n` +
        (name === 'local'
          ? '  admin-backend:\n    url: http://localhost:10108\n    port: 10108\n'
          : '  admin-backend:\n    url: https://admin.example.com\n    port: ${PORT:3001}\n') +
        'Without it, the admin is in the backend (its admin piece), or nowhere (docs/features/admin.md).',
    );
  }
  variables['backend.url'] = variables['admin-backend.url']!;
  variables['backend.port'] = variables['admin-backend.port']!;
  const written = variables['admin-backend.config-dir'];
  let out = join(project.unobase, 'data', 'admin', 'config.yaml');
  if (written) {
    const dir = resolvePlaceholders(written, env);
    if (dir.missing.length > 0) {
      throw new CliError(`admin-backend.config-dir: \${${dir.missing[0]}} is not set (${place})`);
    }
    out = resolve(project.unobase, dir.value, 'config.yaml');
  }
  const comment =
    name === 'local'
      ? '# ${…} come from the variables the admin backend starts with.'
      : `# Start the admin backend with UB_ENV=${name}; \${…} come from its variables.`;
  return write(project, variables, out, [
    `# Written by unobase from ${inFolder(project, project.config.file)} (${name}): the admin backend's settings, the`,
    "# project's at the admin's own address (admin-backend). Written again at each unobase admin, backend-config --admin.",
    comment,
  ]);
}

/** Where `unobase api-types` writes its file: data/api-types/ of the Unobase folder. */
export const apiTypesConfigPath = (project: Project): string => join(project.unobase, 'data', 'api-types', 'config.yaml');

/** `unobase api-types`'s file: the local settings (its database's), as a backend reads them. Returns its path. */
export function apiTypesConfig(project: Project): string {
  return write(project, settings(project, 'local'), apiTypesConfigPath(project), [
    `# Written by unobase api-types from ${inFolder(project, project.config.file)} (local): the database it reads.`,
    '# Written again at each unobase api-types.',
  ]);
}

/** Where `unobase db-types` writes its file: data/db-types/ of the Unobase folder. */
export const dbTypesConfigPath = (project: Project): string => join(project.unobase, 'data', 'db-types', 'config.yaml');

/** `unobase db-types`'s file: the local settings (its database's), as a backend reads them. Returns its path. */
export function dbTypesConfig(project: Project): string {
  return write(project, settings(project, 'local'), dbTypesConfigPath(project), [
    `# Written by unobase db-types from ${inFolder(project, project.config.file)} (local): the database it reads.`,
    '# Written again at each unobase db-types.',
  ]);
}

/** The environment's settings, by key, as the files write them (${…} kept). */
function settings(project: Project, name: string): Record<string, string> {
  try {
    return environmentSettings(project.config, name, null);
  } catch (e) {
    throw cliError(e);
  }
}

/** Writes these settings as a config.yaml, under this header. */
function write(project: Project, variables: Record<string, string>, out: string, header: string[]): string {
  // In the catalog's order (the docs'), nested as in unobase.yaml; this machine's services and the CLI's keys left out.
  const tree: Record<string, unknown> = {};
  for (const setting of SETTINGS) {
    const value = variables[setting.key];
    if (value === undefined || setting.local || CLI_KEYS.has(setting.key)) continue;
    let parent = tree;
    const parts = setting.key.split('.');
    for (const part of parts.slice(0, -1)) parent = (parent[part] ??= {}) as Record<string, unknown>;
    parent[parts.at(-1)!] = typed(setting.key, setting.type, value, out, project.unobase);
  }

  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${header.join('\n')}\n\n${stringify(tree, { lineWidth: 0 })}`);
  return out;
}

/** A value as the file shows it: numbers, true or false, lists; a `${…}` as written. */
function typed(key: string, type: string, value: string, out: string, unobase: string): unknown {
  if (value.includes('${')) return value;
  // The storage folder counts from the file's folder: the same folder unobase.yaml's means.
  if (key === 'storage.local.path' && !isAbsolute(value)) {
    return relative(dirname(out), resolve(unobase, value)).replaceAll('\\', '/');
  }
  if (type === 'integer') return Number(value);
  if (type === 'boolean') return value === 'true';
  if (type === 'list') return value.split(',');
  return value;
}
