/**
 * `unobase backend-config` (docs/get-started/cli.md): the backend's config.yaml, which it reads
 * (`createUnobase()` finds it one folder above its main script; `config` names another), written in the environment's `backend.config-dir`, from the Unobase
 * folder. One environment's settings as unobase.yaml writes them, its own file's over them: `${…}` kept, the backend
 * fills them in at startup, so no secret is written. UB_ENV and UB_DEV_MODE stay the backend's variables.
 */
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { stringify } from 'yaml';

import {
  environmentPlace,
  environmentSettings,
  readEmailTemplates,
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
  'migrate.runner',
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
    "# read by createUnobase (one folder above the backend's src/main.ts). Change unobase.yaml or its environment's file, then write it again.",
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
        'Without it, the admin is in the backend (its admin feature), or nowhere (docs/features/admin.md).',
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

/** Where `unobase types` writes its settings: data/types/ of the Unobase folder. */
export const typesConfigPath = (project: Project): string => join(project.unobase, 'data', 'types', 'config.yaml');

/** `unobase types`'s settings: the local ones (its database's), as a backend reads them. Returns its path. */
export function typesConfig(project: Project): string {
  return write(project, settings(project, 'local'), typesConfigPath(project), [
    `# Written by unobase types from ${inFolder(project, project.config.file)} (local): the database it reads.`,
    '# Written again at each unobase types.',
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

/** Bundle HTML so a deployment only needs config.yaml. Never expand environment variables from a designer's file. */
function embedEmailHtml(folder: string, settings: Record<string, string>): void {
  for (const [key, file] of Object.entries(settings)) {
    if (!key.startsWith('email.templates.') || !key.endsWith('.html-file')) continue;
    const html = key.replace(/-file$/, '');
    if (settings[html]) throw new CliError(`${key} and ${html} cannot both be set`);
    if (isAbsolute(file) || !file.endsWith('.html')) {
      throw new CliError(`${key}: expected a relative .html path in the Unobase folder`);
    }
    try {
      const root = realpathSync(folder);
      const path = realpathSync(resolve(root, file));
      const local = relative(root, path);
      if (isAbsolute(local) || local.startsWith('..' + sep) || !path.endsWith('.html') || !statSync(path).isFile()) {
        throw new CliError(`${key}: expected an .html file inside the Unobase folder`);
      }
      const content = readFileSync(path, 'utf8');
      if (!content.trim() || content.includes('${')) {
        throw new CliError(`${key}: ${file} must contain HTML without environment references. Use {{ link }} for links.`);
      }
      settings[html] = content;
      delete settings[key];
    } catch (error) {
      if (error instanceof CliError) throw error;
      throw new CliError(`${key}: cannot read ${file} (${(error as Error).message})`);
    }
  }
}

/** Writes these settings as a config.yaml, under this header. */
function write(project: Project, variables: Record<string, string>, out: string, header: string[]): string {
  embedEmailHtml(project.unobase, variables);
  const problems: string[] = [];
  readEmailTemplates((key) => variables[key] ?? '', problems);
  if (problems.length) throw new CliError(problems.join('\n  '));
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
