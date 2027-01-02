/**
 * `unobase backend-config` (docs/get-started/cli.md): the backend's config.yaml, which it reads (`createUnobase()` finds
 * it one folder above its main script; `config` names another), written in its app's `config-dir`, from the Unobase folder.
 * One environment's settings as unobase.yaml writes them, its own file's over them: `${…}` kept, the backend fills them in
 * at startup, so no secret is written. UB_ENV and UB_DEV_MODE stay the backend's variables. The file is one app's: its
 * settings are at the top, without `apps` nor its name, then which frontend is the main one, and each by its name. The
 * email templates include their HTML. The build copies emails/translations/ beside config.yaml (build.ts).
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { stringify } from 'yaml';

import {
  booleanSetting,
  catalogKey,
  BACKEND_SETTINGS,
  environmentPlace,
  environmentSettings,
  isTemplateKey,
  namedSettings,
  resolvePlaceholders,
  readEmailTemplates,
  readTranslationFiles,
  readTranslations,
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

/** The backend's copy, beside its config.yaml. */
export const TRANSLATIONS_DIR = 'translations';
/** The builder's, in the Unobase folder. */
export const translationsSource = (project: Project): string => join(project.unobase, 'emails', 'translations');

/** What the backend's files are written from: an environment's settings, its apps, and the files' folder, if it has one. */
export function forBackend(project: Project, name: string, env: NodeJS.ProcessEnv) {
  const variables = settings(project, name);
  const place = environmentPlace(project.config, name, (written) => inFolder(project, written));
  const apps = projectApps(variables, place);
  const key = `apps.${apps.server}.config-dir`;
  const dir = resolvePlaceholders(variables[key] ?? '', env);
  if (dir.missing.length > 0) {
    throw new CliError(`${key}: \${${dir.missing[0]}} is not set (${place})`);
  }
  return { variables, place, apps, folder: dir.value === '' ? undefined : resolve(project.unobase, dir.value) };
}

/** No `config-dir`: what to write. */
export const noFolder = (name: string, { place, apps: { server } }: ReturnType<typeof forBackend>): CliError =>
  new CliError(
    `apps.${server}.config-dir is not set for ${name}: where the backend's files go, from the Unobase folder. ` +
      `In ${place}:\n  apps:\n    ${server}:\n      config-dir: ../backend`,
  );

/** Writes config.yaml, with the environment's settings; returns its path. */
export function backendConfig(project: Project, name = 'local', env: NodeJS.ProcessEnv = process.env): string {
  const backend = forBackend(project, name, env);
  const { variables, place, apps, folder } = backend;
  if (folder === undefined) throw noFolder(name, backend);
  if (name !== 'local') checkAddresses(variables, place);
  embedEmailHtml(project.unobase, variables);
  const translations = translationFiles(project);
  checkContent(variables, backend, translations ?? {});
  const comment =
    name === 'local'
      ? '# ${…} come from the variables the backend starts with.'
      : `# Start the backend with UB_ENV=${name}; \${…} come from its variables.`;
  return write(project, byBackendKey(variables, apps), translations !== undefined, join(folder, 'config.yaml'), [
    `# Written by unobase backend-config from ${inFolder(project, project.config.file)} (${name}): the backend's settings,`,
    "# read by createUnobase (one folder above the backend's src/main.ts). Change unobase.yaml or its environment's file, then write it again.",
    comment,
  ]);
}

/** An environment's settings by the keys of the backend's file: its app's at the top, and what it needs of the frontends. */
function byBackendKey(variables: Record<string, string>, { server, pages, main }: ReturnType<typeof projectApps>): Record<string, string> {
  const own: Record<string, string> = {};
  for (const [key, value] of Object.entries(variables)) {
    if (!isBackendKey(key)) continue;
    if (!key.startsWith('apps.')) own[key] = value;
    else if (isTemplateKey(key)) own[key.replace(/^apps\./, 'frontends.')] = value;
    else if (key.startsWith(`apps.${server}.`)) own[key.slice(`apps.${server}.`.length)] = value;
  }
  // One server for the pages and the API: its own address, written already. Its name is needed when an email says it.
  const said = Object.keys(variables).some((key) => key.startsWith(`apps.${server}.emails.`) || /^email\.custom\.[^.]+\.app$/.test(key));
  if (said || pages.some((name) => name !== server)) {
    own['main-frontend'] = main;
    for (const name of pages) own[`frontends.${name}.url`] = variables[`apps.${name}.url`] ?? '';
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

/** Read the source locales to validate templates before writing any output. */
export function translationFiles(project: Project): Record<string, unknown> | undefined {
  const folder = translationsSource(project);
  if (!existsSync(folder)) return;
  try {
    return readTranslationFiles(folder);
  } catch (error) {
    throw cliError(error);
  }
}

/** Checks the shared emails and translations with an environment's apps and locale. */
export function checkContent(emails: Record<string, string>, { variables, place, apps }: ReturnType<typeof forBackend>, translations: Record<string, unknown>): void {
  const problems: string[] = [];
  const texts = readTranslations(translations, variables['default-locale'] ?? '', problems);
  readEmailTemplates(emails, problems, texts, 'apps', apps.pages);
  if (problems.length) throw new CliError(`${place}: ${problems.join('\n  ')}`);
}

/** Each `html-file` as its `html`, so a deployment needs no other file. Never expand environment variables from a designer's file. */
export function embedEmailHtml(folder: string, settings: Record<string, string>): void {
  for (const [key, file] of Object.entries(settings)) {
    if (!isTemplateKey(key) || !key.endsWith('.html-file')) continue;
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

/** Write settings and templates together. Locale files stay in translations/. */
function write(project: Project, variables: Record<string, string>, translated: boolean, out: string, header: string[]): string {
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
  if (translated) tree['translations-dir'] = TRANSLATIONS_DIR;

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
