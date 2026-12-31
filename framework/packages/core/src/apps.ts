/**
 * A project's apps (docs/get-started/configuration.md, "The apps"): `apps.<name>` in unobase.yaml, as many as it has, its
 * backend among them, each with a type. The CLI reads them, and writes each app its own file: the backend's
 * (config.yaml) has its settings without `apps` nor a name ({@link BACKEND_SETTINGS}, settings.ts).
 */
import { isAuthEmail } from './email-templates.ts';
import { namesUnder } from './names.ts';
import type { Env } from './settings.ts';

/** `fullstack`: one server for the pages and the API, on one address. */
export const APP_TYPES = ['frontend', 'backend', 'fullstack'] as const;
export type AppType = (typeof APP_TYPES)[number];

/** An app's name, the builder's choice. */
export const APP_NAME = /^[a-z][a-z0-9-]*$/;

/** How the catalog writes the settings each app has: `apps.<name>.url`. */
export const EACH_APP = 'apps.<name>';

/** The same in the backend's file, of each frontend. */
export const EACH_FRONTEND = 'frontends.<name>';

/** How it writes the builder's own emails, whose names are theirs. */
export const EACH_EMAIL = 'email.templates.<name>';

/**
 * A setting's key in the catalog: `apps.web.url` is `apps.<name>.url`, `email.templates.new-order.text` is
 * `email.templates.<name>.text`, the others are themselves.
 */
export const catalogKey = (key: string): string =>
  key
    .replace(/^(apps|frontends)\.[a-z][a-z0-9-]*(?=\.|$)/, '$1.<name>')
    .replace(/^email\.templates\.([a-z][a-z0-9-]*)(?=\.|$)/, (own, name: string) => (isAuthEmail(name) ? own : EACH_EMAIL));

const PAGES: readonly AppType[] = ['frontend', 'fullstack'];
const SERVERS: readonly AppType[] = ['backend', 'fullstack'];

/** The settings that not every type of app has, with the types that do. */
const ONLY_IN: Readonly<Record<string, readonly AppType[]>> = {
  main: PAGES,
  'auth-client-id': ['frontend'],
  port: SERVERS,
  'max-body-size-kb': SERVERS,
  'function-timeout-seconds': SERVERS,
  'client-address-header': SERVERS,
};

/** Whether an app of this type is the project's backend. */
export const isServer = (type: string): boolean => (SERVERS as readonly string[]).includes(type);

export interface Apps {
  /** The project's backend: its app with type backend or fullstack. */
  server: string;
  /** The apps with pages: the frontends, or the fullstack app. In the files' order. */
  pages: string[];
  /** Of them, the one the links in emails go to: the only one, or the one with `main: true`. */
  main: string;
}

/**
 * The project's apps, from its settings; what is wrong with them goes to `problems` (then a name may be '').
 *
 * @param settings by key; an empty value counts as unset.
 */
export function readApps(settings: Env, problems: string[]): Apps {
  const names = namesUnder(settings, 'apps');
  const typed = (types: readonly AppType[]) =>
    names.filter((name) => (types as readonly string[]).includes(settings[`apps.${name}.type`] ?? ''));
  const apps: Apps = { server: '', pages: typed(PAGES), main: '' };
  if (names.length === 0) {
    problems.push("apps is required: the project's frontend and its backend, or one app for both (type: fullstack)");
    return apps;
  }

  const before = problems.length;
  for (const name of names) {
    const type = settings[`apps.${name}.type`] ?? '';
    if (type === '') problems.push(`apps.${name}.type is required`);
    else if (!(APP_TYPES as readonly string[]).includes(type)) {
      problems.push(`apps.${name}.type must be one of ${APP_TYPES.join(', ')}, got: ${type}`);
    } else {
      for (const [key, types] of Object.entries(ONLY_IN)) {
        if (settings[`apps.${name}.${key}`] && !types.includes(type as AppType)) {
          problems.push(`apps.${name}.${key}: not for a ${type}`);
        }
      }
      if (!PAGES.includes(type as AppType)) {
        const emails = Object.keys(settings).filter((key) => settings[key] && key.startsWith(`apps.${name}.email.`));
        problems.push(...emails.map((key) => `${key}: not for a ${type}`));
      }
      if (type === 'frontend' && settings[`apps.${name}.auth-client-id`] && settings['auth.mode'] === 'default') {
        problems.push(`apps.${name}.auth-client-id needs auth.mode: external`);
      }
    }
  }
  // Which app is which depends on the types.
  if (problems.length > before) return apps;

  const servers = typed(SERVERS);
  const both = 'or one server for both (type: fullstack)';
  if (servers.length === 0) problems.push(`apps: no backend: an app with type: backend, ${both}`);
  if (servers.length > 1) problems.push(`apps: one backend for a project, there are several: ${servers.join(', ')}`);
  apps.server = servers[0] ?? '';

  if (apps.pages.length === 0) problems.push(`apps: no frontend: an app with type: frontend, ${both}`);
  const main = apps.pages.filter((name) => settings[`apps.${name}.main`] === 'true');
  for (const name of apps.pages) {
    const value = settings[`apps.${name}.main`] || 'false';
    if (value !== 'true' && value !== 'false') problems.push(`apps.${name}.main must be true or false, got: ${value}`);
  }
  if (problems.length === before && apps.pages.length > 1 && main.length === 0) {
    problems.push(`apps: several frontends (${apps.pages.join(', ')}): main: true in the one where the links in emails go`);
  }
  if (main.length > 1) problems.push(`apps: main: true in one frontend only: ${main.join(', ')}`);
  apps.main = main[0] ?? apps.pages[0] ?? '';
  return apps;
}
