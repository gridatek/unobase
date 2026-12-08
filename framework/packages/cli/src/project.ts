/**
 * A Unobase project (docs/cli.md): a folder with `unobase/` in it, like Supabase's `supabase/`: its settings
 * (`unobase.yaml`, which the CLI turns into the local `.env`), the SQL (`db/`) and, optionally, services of its own
 * (`compose.yaml`, on top of the framework's). The rest of the folder is the builder's: backends, frontends.
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { checkEnvironments, type Config, environmentSettings, readConfig, writeLocalEnv } from './config.ts';
import { CliError } from './errors.ts';

export { CliError } from './errors.ts';

export interface Project {
  /** The project folder, absolute. */
  dir: string;
  /** Its `unobase/` folder, absolute: `unobase.yaml`, `.env`, `db/`, its own `compose.yaml`. Docker Compose runs there. */
  unobase: string;
  /** Its SQL, absolute: `unobase/db/`. */
  db: string;
  /** The project's name (unobase.yaml's `project`). */
  name: string;
  /** Its settings: `unobase/unobase.yaml`. */
  config: Config;
  /** The local environment's settings, as written to `envFile`. */
  env: Record<string, string>;
  /** `unobase/.env`, absolute: generated from unobase.yaml. */
  envFile: string;
}

/** The folder of Unobase in a project. */
export const UNOBASE = 'unobase';

export const isProject = (dir: string): boolean => existsSync(join(dir, UNOBASE, 'db'));

const OWN_COMPOSE =
  ' Its compose.yaml is the framework\'s now: keep only the services you added, in unobase/compose.yaml (docs/cli.md, "From an older version").';

/** What a project made by an older version has: what to move, or ''. */
function olderLayout(dir: string): string {
  // 0.5: infra/ (compose.yaml, .env) and db/ side by side. Before: compose.yaml and .env in the project folder.
  if (existsSync(join(dir, 'infra', 'compose.yaml')) && existsSync(join(dir, 'db'))) {
    return ` A project made by 0.5: move db/ into unobase/, its settings into unobase/unobase.yaml.${OWN_COMPOSE}`;
  }
  if (existsSync(join(dir, 'compose.yaml')) && existsSync(join(dir, 'db'))) {
    return ` A project made before 0.5: move db/ into unobase/, its settings into unobase/unobase.yaml.${OWN_COMPOSE}`;
  }
  return '';
}

/** The project at `start` or in a folder above it (from inside `unobase/` too). */
export function findProject(start: string): Project {
  let dir = resolve(start);
  while (!isProject(dir)) {
    const parent = dirname(dir);
    if (parent === dir) {
      throw new CliError(
        `Not in a Unobase project: no unobase/db/ in ${resolve(start)} or above. ` +
          'Run the command in a project folder, or pass --project <folder>.' +
          olderLayout(resolve(start)),
      );
    }
    dir = parent;
  }
  return loadProject(dir);
}

/** The project in `dir`: its unobase.yaml read and checked, its local .env written when it changed. */
export function loadProject(dir: string): Project {
  const unobase = join(dir, UNOBASE);
  const config = readConfig(unobase);
  const db = join(unobase, 'db');
  checkEnvironments(config, db);
  const env = environmentSettings(config, 'local');
  return { dir, unobase, db, name: config.project, config, env, envFile: writeLocalEnv(unobase, env, config.file) };
}

/**
 * A `.env` file, like Docker Compose reads it for the cases Unobase uses: `KEY=value` lines, `#` comments, values
 * optionally in single or double quotes.
 */
export function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote)) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

/** The Unobase repository's root (it has framework/packages/core) at or above `dir`; null elsewhere. */
export function workspaceRoot(dir: string): string | null {
  for (let current = resolve(dir); ; current = dirname(current)) {
    if (existsSync(join(current, 'framework', 'packages', 'core', 'package.json'))) return current;
    if (dirname(current) === current) return null;
  }
}
