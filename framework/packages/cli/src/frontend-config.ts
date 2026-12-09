/**
 * `unobase frontend-config` (docs/get-started/cli.md): the frontend's config.json, which it reads at startup
 * (`loadConfig()` of @unobase/client), written in the environment's `frontend.config-dir`, from the Unobase folder. The
 * frontend never reads unobase.yaml: it gets what the browser needs, never a secret: the backend's URL, the public
 * files' URL, in external mode its own client at the login server if it has one, and dev mode (UB_DEV_MODE, as the
 * backend reads it: the variable of the shell it runs in).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { environmentPlace, environmentVariables, label, resolvePlaceholders } from '@unobase/core/settings';

import { cliError } from './config.ts';
import { CliError, inFolder, type Project } from './project.ts';

/** config.json's fields (FrontendConfig of @unobase/client), each from its setting; not written: empty. */
const FIELDS = {
  backendUrl: 'UB_BACKEND_URL',
  storageUrl: 'UB_STORAGE_PUBLIC_URL',
} as const;

/**
 * Writes the environment's config.json; returns its path. Only the `${…}` of what it writes are read from `env`: the
 * backend's secrets aren't needed here.
 */
export function frontendConfig(project: Project, name = 'local', env: NodeJS.ProcessEnv = process.env): string {
  let variables: Record<string, string>;
  try {
    variables = environmentVariables(project.config, name, null);
  } catch (e) {
    throw cliError(e);
  }
  const place = environmentPlace(project.config, name, (written) => inFolder(project, written));
  const dir = variables['UB_FRONTEND_CONFIG_DIR'];
  if (!dir) {
    throw new CliError(
      `frontend.config-dir is not set for ${name}: where the frontend's config.json goes, from the Unobase folder. ` +
        `In ${place}:\n  frontend:\n    config-dir: ../frontend/public`,
    );
  }
  const problems: string[] = [];
  const value = (variable: string): string => {
    const resolved = resolvePlaceholders(variables[variable] ?? '', env);
    for (const ref of resolved.missing) problems.push(`${label(variable)}: \${${ref}} is not set (${place})`);
    return resolved.value;
  };
  const config = {
    backendUrl: value(FIELDS.backendUrl),
    storageUrl: value(FIELDS.storageUrl),
    // External mode: a frontend's own client at the login server. Empty: the backend's (GET /auth/config), never copied
    // here, so it can't go stale.
    authClientId: value('UB_FRONTEND_AUTH_CLIENT_ID'),
    devMode: devMode(env, problems),
  };
  const out = resolve(project.unobase, value('UB_FRONTEND_CONFIG_DIR'), 'config.json');
  if (problems.length > 0) throw new CliError(problems.join('\n'));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(config, null, 2) + '\n');
  return out;
}

/** UB_DEV_MODE, as the backend reads it: true or false, not set: false; anything else a problem. */
function devMode(env: NodeJS.ProcessEnv, problems: string[]): boolean {
  const raw = (env['UB_DEV_MODE'] ?? '').toLowerCase();
  if (raw !== '' && raw !== 'true' && raw !== 'false') problems.push(`UB_DEV_MODE must be true or false, got: ${raw}`);
  return raw === 'true';
}
