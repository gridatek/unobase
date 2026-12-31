/**
 * `unobase backend-config` (docs/get-started/cli.md): the backend's config.yaml, which it reads (`createUnobase()` finds
 * it one folder above its main script; `config` names another), written in its app's `config-dir`, from the Unobase folder.
 * One environment's settings as unobase.yaml writes them, its own file's over them: `${…}` kept, the backend fills them in
 * at startup, so no secret is written. UB_ENV and UB_DEV_MODE stay the backend's variables. The file is one app's: its
 * settings are at the top, without `apps` nor its name, then which frontend is the main one, and each by its name.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { stringify } from 'yaml';

import {
  BACKEND_SETTINGS,
  booleanSetting,
  catalogKey,
  environmentPlace,
  environmentSettings,
  namedSettings,
  namesUnder,
  readEmailTemplates,
  readTranslations,
  resolvePlaceholders,
} from '@unobase/core/settings';

import { checkAddresses, cliError, projectApps } from './config.ts';
import { CliError, inFolder, type Project } from './project.ts';

/**
 * Not the backend's as they are: what only the CLI reads of the apps (which is the backend, which frontend is the main
 * one, where it writes their files), and the migrations' account, the tables' owner, whom row-level security doesn't bind.
 */
const CLI_KEYS = new Set([
  'apps.<name>.type',
  'apps.<name>.main',
  'apps.<name>.config-dir',
  'migrate.runner',
  'db.migration-user',
  'db.migration-password',
]);

/** Whether the backend's file has this setting of unobase.yaml's. */
export const isBackendKey = (key: string): boolean => !CLI_KEYS.has(catalogKey(key));

/** Writes config.yaml, with the environment's settings; returns its path. */
export function backendConfig(project: Project, name = 'local', env: NodeJS.ProcessEnv = process.env): string {
  const variables = settings(project, name);
  const place = environmentPlace(project.config, name, (written) => inFolder(project, written));
  if (name !== 'local') checkAddresses(variables, place);
  const apps = projectApps(variables, place);
  const { server } = apps;
  const key = `apps.${server}.config-dir`;
  const written = variables[key];
  if (!written) {
    throw new CliError(
      `${key} is not set for ${name}: where the backend's config.yaml goes, from the Unobase folder. ` +
        `In ${place}:\n  apps:\n    ${server}:\n      config-dir: ../backend`,
    );
  }
  const dir = resolvePlaceholders(written, env);
  if (dir.missing.length > 0) {
    throw new CliError(`${key}: \${${dir.missing[0]}} is not set (${place})`);
  }
  const out = resolve(project.unobase, dir.value, 'config.yaml');
  const comment =
    name === 'local'
      ? '# ${…} come from the variables the backend starts with.'
      : `# Start the backend with UB_ENV=${name}; \${…} come from its variables.`;
  embedEmailHtml(project.unobase, variables);
  nameAppAddresses(variables);
  const problems: string[] = [];
  const translations = translationFiles(project.unobase);
  readEmailTemplates(variables, problems, readTranslations(translations, variables['default-locale'] ?? '', problems), 'apps');
  if (problems.length) throw new CliError(problems.join('\n  '));
  return write(project, ofBackend(variables, apps), translations, out, [
    `# Written by unobase backend-config from ${inFolder(project, project.config.file)} (${name}): the backend's settings,`,
    "# read by createUnobase (one folder above the backend's src/main.ts). Change unobase.yaml or its environment's file, then write it again.",
    comment,
  ]);
}

/** The backend's settings, by its own file's keys: its app's at the top, and what it needs of the frontends. */
function ofBackend(variables: Record<string, string>, { server, pages, main }: ReturnType<typeof projectApps>): Record<string, string> {
  const own: Record<string, string> = {};
  for (const [key, value] of Object.entries(variables)) {
    if (!isBackendKey(key)) continue;
    if (!key.startsWith('apps.')) own[key] = value;
    else if (key.startsWith(`apps.${server}.`) && !key.startsWith(`apps.${server}.email.`)) own[key.slice(`apps.${server}.`.length)] = value;
  }
  // One server for the pages and the API: its own address, written already.
  const emailsOf = (name: string) => Object.keys(variables).filter((key) => key.startsWith(`apps.${name}.email.`));
  if (pages.some((name) => name !== server || emailsOf(name).length > 0)) {
    own['main-frontend'] = main;
    for (const name of pages) {
      for (const key of [`apps.${name}.url`, ...emailsOf(name)]) own[key.replace(/^apps/, 'frontends')] = variables[key] ?? '';
    }
  }
  const clients = pages.flatMap((name) => variables[`apps.${name}.auth-client-id`] ?? []).filter((id) => id !== variables['auth.external.client-id']);
  if (clients.length > 0) own['auth.external.other-client-ids'] = clients.join(',');
  return own;
}

/** The environment's settings, by key, as the files write them (${…} kept). */
function settings(project: Project, name: string): Record<string, string> {
  try {
    return environmentSettings(project.config, name, null);
  } catch (e) {
    throw cliError(e);
  }
}

/** A template of an email: Unobase's own, for every app or for one, or the builder's. */
const EMAIL_TEMPLATE = /^((apps\.[^.]+\.)?email\.auth|email\.templates)\./;

/** `{{ apps.dashboard.url }}` in a template: that app's address, as the files write it. The backend doesn't know the apps. */
function nameAppAddresses(settings: Record<string, string>): void {
  for (const key of Object.keys(settings).filter((each) => EMAIL_TEMPLATE.test(each))) {
    settings[key] = settings[key]!.replace(/\{\{\s*apps\.([\w-]+)\.url\s*\}\}/g, (_, app: string) => {
      const url = settings[`apps.${app}.url`];
      if (!url) throw new CliError(`${key}: no app "${app}" with an address (${namesUnder(settings, 'apps').join(', ')})`);
      return url;
    });
  }
}

/** Bundle HTML so a deployment only needs config.yaml. Never expand environment variables from a designer's file. */
function embedEmailHtml(folder: string, settings: Record<string, string>): void {
  for (const [key, file] of Object.entries(settings)) {
    if (!EMAIL_TEMPLATE.test(key) || !key.endsWith('.html-file')) continue;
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

/** The translations/ folder (docs/features/translations.md): its .json files' content, by locale. */
function translationFiles(folder: string): Record<string, unknown> {
  const translations = join(folder, 'translations');
  if (!existsSync(translations)) return {};
  const files = readdirSync(translations).filter((file) => file.endsWith('.json')).sort();
  return Object.fromEntries(
    files.map((file) => {
      try {
        return [file.slice(0, -'.json'.length), JSON.parse(readFileSync(join(translations, file), 'utf8'))];
      } catch (error) {
        throw new CliError(`translations/${file}: not valid JSON (${(error as Error).message})`);
      }
    }),
  );
}

/** Writes the backend's settings as a config.yaml, under this header. */
function write(project: Project, variables: Record<string, string>, translations: object, out: string, header: string[]): string {
  // In the catalog's order (the docs'), nested as in unobase.yaml; this machine's services left out.
  const tree: Record<string, unknown> = {};
  for (const setting of namedSettings(variables, BACKEND_SETTINGS)) {
    const value = variables[setting.key];
    if (value === undefined || setting.local) continue;
    let parent = tree;
    const parts = setting.key.split('.');
    for (const part of parts.slice(0, -1)) {
      // Its own: an app or an email may be called `constructor`.
      if (!Object.hasOwn(parent, part)) parent[part] = {};
      parent = parent[part] as Record<string, unknown>;
    }
    parent[parts.at(-1)!] = typed(setting.key, setting.type, value, out, project.unobase);
  }
  if (Object.keys(translations).length > 0) tree['translations'] = translations;

  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${header.join('\n')}\n\n${stringify(tree, { lineWidth: 0 })}`);
  return out;
}

/** A value as the file shows it: numbers, true or false, lists; a `${…}` as written. */
function typed(key: string, type: string, value: string, out: string, unobase: string): unknown {
  // A comma in a ${NAME:a,b} isn't between two values.
  if (type === 'list') return value.split(/,(?![^{}]*\})/);
  if (value.includes('${')) return value;
  // The storage folder counts from the file's folder: the same folder unobase.yaml's means.
  if (key === 'storage.local.path' && !isAbsolute(value)) {
    return relative(dirname(out), resolve(unobase, value)).replaceAll('\\', '/');
  }
  if (type === 'integer') return Number(value);
  if (type === 'boolean') {
    const flag = booleanSetting(value);
    if (flag === undefined) throw new CliError(`${key} must be true or false, got: ${value}`);
    return flag;
  }
  return value;
}
