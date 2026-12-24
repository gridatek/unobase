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

import { cliError } from './config.ts';
import { CliError, inFolder, type Project } from './project.ts';

/** config.json's fields (FrontendConfig of @unobase/client), each from its setting; not written: empty. */
const FIELDS = {
  backendUrl: 'backend.url',
  storageUrl: 'storage.public-url',
} as const;

/**
 * Writes the environment's config.json; returns its path. Only the `${…}` of what it writes are read from `env`: the
 * backend's secrets aren't needed here. `admin` (`--admin`): the admin page's, when it is hosted on its own
 * (docs/features/admin.md), in admin-frontend.config-dir: its API the admin backend's (admin-backend.url), else the
 * backend's (its admin feature); its own client at the login server, admin-frontend.auth-client-id.
 */
export function frontendConfig(
  project: Project,
  name = 'local',
  env: NodeJS.ProcessEnv = process.env,
  admin = false,
): string {
  let variables: Record<string, string>;
  try {
    variables = environmentSettings(project.config, name, null);
  } catch (e) {
    throw cliError(e);
  }
  const place = environmentPlace(project.config, name, (written) => inFolder(project, written));
  const dirKey = admin ? 'admin-frontend.config-dir' : 'frontend.config-dir';
  if (!variables[dirKey]) {
    throw new CliError(
      admin
        ? `admin-frontend.config-dir is not set for ${name}: where the admin page's config.json goes, when it is hosted ` +
            `on its own. In ${place}:\n  admin-frontend:\n    config-dir: ../admin-page\n` +
            'Without it, the admin page is at its backend (/admin/), which serves its config.json.'
        : `frontend.config-dir is not set for ${name}: where the frontend's config.json goes, from the Unobase folder. ` +
            `In ${place}:\n  frontend:\n    config-dir: ../frontend/public`,
    );
  }
  const problems: string[] = [];
  const value = (variable: string): string => {
    const resolved = resolvePlaceholders(variables[variable] ?? '', env);
    for (const ref of resolved.missing) problems.push(`${variable}: \${${ref}} is not set (${place})`);
    return resolved.value;
  };
  const config = admin
    ? {
        // The admin apart (admin-backend), else in the backend.
        backendUrl: value(variables['admin-backend.url'] ? 'admin-backend.url' : FIELDS.backendUrl),
        storageUrl: '',
        authClientId: value('admin-frontend.auth-client-id'),
        devMode: devMode(env, problems),
      }
    : {
        backendUrl: value(FIELDS.backendUrl),
        storageUrl: value(FIELDS.storageUrl),
        // External mode: a frontend's own client at the login server. Empty: the backend's (GET /api/auth/config), never
        // copied here, so it can't go stale.
        authClientId: value('frontend.auth-client-id'),
        devMode: devMode(env, problems),
      };
  const out = resolve(project.unobase, value(dirKey), 'config.json');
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
