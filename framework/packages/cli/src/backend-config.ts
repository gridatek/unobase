/**
 * `unobase backend-config` (docs/get-started/cli.md): the backend's config.yaml, which it reads
 * (`createBackend({ config: '…/config.yaml' })`), written in the environment's `backend.config-dir`, from the Unobase
 * folder. One environment's settings as unobase.yaml writes them, its own file's over them: `${…}` kept, the backend
 * fills them in at startup, so no secret is written. UB_ENV and UB_DEV_MODE stay the backend's variables.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';

import { stringify } from 'yaml';

import {
  environmentPlace,
  environmentVariables,
  label,
  resolvePlaceholders,
  SETTINGS,
  variableName,
} from '@unobase/core/settings';

import { cliError } from './config.ts';
import { CliError, inFolder, type Project } from './project.ts';

/** Not the backend's: where the CLI writes the apps' files, and what only the frontend's config.json has. */
const CLI_KEYS = new Set(['frontend.config-dir', 'frontend.auth-client-id', 'backend.config-dir']);

/** Writes the environment's config.yaml; returns its path. */
export function backendConfig(project: Project, name = 'local', env: NodeJS.ProcessEnv = process.env): string {
  let variables: Record<string, string>;
  try {
    variables = environmentVariables(project.config, name, null);
  } catch (e) {
    throw cliError(e);
  }
  const place = environmentPlace(project.config, name, (written) => inFolder(project, written));
  const written = variables['UB_BACKEND_CONFIG_DIR'];
  if (!written) {
    throw new CliError(
      `backend.config-dir is not set for ${name}: where the backend's config.yaml goes, from the Unobase folder. ` +
        `In ${place}:\n  backend:\n    config-dir: ../backend`,
    );
  }
  const dir = resolvePlaceholders(written, env);
  if (dir.missing.length > 0) {
    throw new CliError(`${label('UB_BACKEND_CONFIG_DIR')}: \${${dir.missing[0]}} is not set (${place})`);
  }
  const out = resolve(project.unobase, dir.value, 'config.yaml');

  // In the catalog's order (the docs'), nested as in unobase.yaml; this machine's services and the CLI's keys left out.
  const settings: Record<string, unknown> = {};
  for (const setting of SETTINGS) {
    const value = variables[variableName(setting.key)];
    if (value === undefined || setting.local || CLI_KEYS.has(setting.key)) continue;
    let parent = settings;
    const parts = setting.key.split('.');
    for (const part of parts.slice(0, -1)) parent = (parent[part] ??= {}) as Record<string, unknown>;
    parent[parts.at(-1)!] = typed(setting.key, setting.type, value, out, project.unobase);
  }

  const header = [
    `# Written by unobase backend-config from ${inFolder(project, project.config.file)} (${name}): the backend's settings,`,
    "# read by createBackend({ config: '…/config.yaml' }). Change unobase.yaml or its environment's file, then write it again.",
    name === 'local'
      ? '# ${…} come from the variables the backend starts with.'
      : `# Start the backend with UB_ENV=${name}; \${…} come from its variables.`,
  ].join('\n');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${header}\n\n${stringify(settings, { lineWidth: 0 })}`);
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
