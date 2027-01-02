/**
 * `unobase frontend-config` (docs/get-started/cli.md): each frontend's config.json, which it reads at startup
 * (`loadConfig()` of @unobase/client), written in its app's `config-dir`, from the Unobase folder. A
 * frontend never reads unobase.yaml: it gets what the browser needs, never a secret: the backend's URL, the public
 * files' URL, the app's default locale, in external mode its own client at the login server if it has one, and dev mode
 * (UB_DEV_MODE, as the backend reads it: the variable of the shell it runs in).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { booleanSetting, catalogKey, environmentPlace, environmentSettings, resolvePlaceholders } from '@unobase/core/settings';

import { checkAddresses, cliError, projectApps } from './config.ts';
import { CliError, inFolder, type Project } from './project.ts';

/** What config.json is written from, and where, with the backend's address. */
const KEYS: readonly string[] = ['apps.<name>.auth-client-id', 'apps.<name>.config-dir', 'storage.public-url', 'default-locale'];

/** Whether a frontend's config.json is written from this setting; `server`: the backend's app. */
export const isFrontendKey = (key: string, server: string): boolean => key === `apps.${server}.url` || KEYS.includes(catalogKey(key));

/**
 * Writes the environment's config.json of each frontend that has a `config-dir`; returns their paths. Only the `${…}` of
 * what it writes are read from `env`: the backend's secrets aren't needed here.
 */
export function frontendConfig(project: Project, name = 'local', env: NodeJS.ProcessEnv = process.env): string[] {
  let variables: Record<string, string>;
  try {
    variables = environmentSettings(project.config, name, null);
  } catch (e) {
    throw cliError(e);
  }
  const place = environmentPlace(project.config, name, (written) => inFolder(project, written));
  const { server, pages } = projectApps(variables, place);
  const frontends = pages.filter((app) => app !== server);
  if (frontends.length === 0) {
    throw new CliError(
      `${place}: no app with type: frontend, whose config.json to write. ${server} (fullstack) has its pages and its API on one address, and needs no config.json.`,
    );
  }
  const written = frontends.filter((app) => variables[`apps.${app}.config-dir`]);
  if (written.length === 0) {
    throw new CliError(
      `apps.${frontends[0]}.config-dir is not set for ${name}: where the frontend's config.json goes, from the Unobase folder. ` +
        `In ${place}:\n  apps:\n    ${frontends[0]}:\n      config-dir: ../frontend/public`,
    );
  }
  if (name !== 'local') checkAddresses(variables, place, Object.keys(variables).filter((key) => isFrontendKey(key, server)));
  const problems: string[] = [];
  const value = (variable: string): string => {
    const resolved = resolvePlaceholders(variables[variable] ?? '', env);
    for (const ref of resolved.missing) problems.push(`${variable}: \${${ref}} is not set (${place})`);
    return resolved.value;
  };
  const shared = {
    backendUrl: value(`apps.${server}.url`),
    storageUrl: value('storage.public-url'),
    defaultLocale: value('default-locale'),
  };
  const dev = devMode(env, problems);
  const files = written.map((app) => ({
    out: resolve(project.unobase, value(`apps.${app}.config-dir`), 'config.json'),
    // External mode: a frontend's own client at the login server. Empty: the backend's (GET /api/auth/config), never
    // copied here, so it can't go stale.
    config: { app, ...shared, authClientId: value(`apps.${app}.auth-client-id`), devMode: dev },
  }));
  if (problems.length > 0) throw new CliError(problems.join('\n'));
  for (const { out, config } of files) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(config, null, 2) + '\n');
  }
  return files.map((file) => file.out);
}

/** UB_DEV_MODE, as the backend reads it: true or false, not set: false; anything else a problem. */
function devMode(env: NodeJS.ProcessEnv, problems: string[]): boolean {
  const raw = env['UB_DEV_MODE'];
  if (!raw) return false;
  const value = booleanSetting(raw);
  if (value === undefined) problems.push(`UB_DEV_MODE must be true or false, got: ${raw}`);
  return value ?? false;
}
