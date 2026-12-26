/**
 * `unobase frontend-config` (docs/get-started/cli.md): the frontend's config.json, which it reads at startup
 * (`loadConfig()` of @unobase/client), written in the environment's `frontend.config-dir`, from the Unobase folder. The
 * frontend never reads unobase.yaml: it gets what the browser needs, never a secret: the backend's URL, the public
 * files' URL, in external mode its own client at the login server if it has one, and dev mode (UB_DEV_MODE, as the
 * backend reads it: the variable of the shell it runs in).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { environmentPlace, environmentSettings, resolvePlaceholders } from '@unobase/core/settings';

import { checkAddresses, cliError } from './config.ts';
import { CliError, inFolder, type Project } from './project.ts';

/** What config.json is written from, and where. */
export const FRONTEND_KEYS: readonly string[] = ['backend.url', 'storage.public-url', 'frontend.auth-client-id', 'frontend.config-dir'];

/** config.json's fields (FrontendConfig of @unobase/client), each from its setting; not written: empty. */
const FIELDS = {
  backendUrl: 'backend.url',
  storageUrl: 'storage.public-url',
} as const;

/**
 * Writes the environment's config.json; returns its path. Only the `${…}` of what it writes are read from `env`: the
 * backend's secrets aren't needed here.
 */
export function frontendConfig(project: Project, name = 'local', env: NodeJS.ProcessEnv = process.env): string {
  let variables: Record<string, string>;
  try {
    variables = environmentSettings(project.config, name, null);
  } catch (e) {
    throw cliError(e);
  }
  const place = environmentPlace(project.config, name, (written) => inFolder(project, written));
  if (!variables['frontend.config-dir']) {
    throw new CliError(
      `frontend.config-dir is not set for ${name}: where the frontend's config.json goes, from the Unobase folder. ` +
        `In ${place}:\n  frontend:\n    config-dir: ../frontend/public`,
    );
  }
  if (name !== 'local') {
    checkAddresses(variables, place, [...FRONTEND_KEYS]);
    checkFolder(project, name, variables['frontend.config-dir'], place);
  }
  const problems: string[] = [];
  const value = (variable: string): string => {
    const resolved = resolvePlaceholders(variables[variable] ?? '', env);
    for (const ref of resolved.missing) problems.push(`${variable}: \${${ref}} is not set (${place})`);
    return resolved.value;
  };
  const config = {
    backendUrl: value(FIELDS.backendUrl),
    storageUrl: value(FIELDS.storageUrl),
    // External mode: a frontend's own client at the login server. Empty: the backend's (GET /api/auth/config), never
    // copied here, so it can't go stale.
    authClientId: value('frontend.auth-client-id'),
    devMode: devMode(env, problems),
  };
  const out = resolve(project.unobase, value('frontend.config-dir'), 'config.json');
  if (problems.length > 0) throw new CliError(problems.join('\n'));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(config, null, 2) + '\n');
  return out;
}

/**
 * Another environment's config.json never goes where this machine's is: the browser reads one name, so it would replace
 * it, and the next build here would call that environment.
 */
function checkFolder(project: Project, name: string, folder: string, place: string): void {
  let local: string | undefined;
  try {
    local = environmentSettings(project.config, 'local', null)['frontend.config-dir'];
  } catch {
    return; // No local environment (a deployment's checkout without it).
  }
  if (local === undefined || resolve(project.unobase, local) !== resolve(project.unobase, folder)) return;
  throw new CliError(
    `frontend.config-dir: ${folder} is this machine's config.json's folder too (local), which ${name}'s would replace. In ${place}, ` +
      `the build's folder, and write it there after the build:\n  frontend:\n    config-dir: ../frontend/dist`,
  );
}

/** UB_DEV_MODE, as the backend reads it: true or false, not set: false; anything else a problem. */
function devMode(env: NodeJS.ProcessEnv, problems: string[]): boolean {
  const raw = (env['UB_DEV_MODE'] ?? '').toLowerCase();
  if (raw !== '' && raw !== 'true' && raw !== 'false') problems.push(`UB_DEV_MODE must be true or false, got: ${raw}`);
  return raw === 'true';
}
