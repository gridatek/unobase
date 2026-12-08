/**
 * A Unobase project (docs/cli.md): a folder with `unobase/` in it, like Supabase's `supabase/`: the SQL (`db/`), the
 * environment (`compose.yaml`, `.env`: Docker Compose runs there) and the CLI's settings (`unobase.json`). The rest of
 * the folder is the builder's: backends, frontends.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** `unobase/unobase.json`: settings the commands can't guess. Every field is optional; paths are from the project. */
export interface ProjectSettings {
  /** `unobase api-types`: where to write the TypeScript types, and their names. */
  apiTypes?: {
    out?: string;
    name?: string;
    endpoints?: string;
  };
  /** The backend's folder, which `unobase dev` runs: `backend` by default (`unobase new backend --dir`). */
  backend?: string;
}

export interface Project {
  /** The project folder, absolute. */
  dir: string;
  /** Its `unobase/` folder, absolute: `compose.yaml` and `.env` (where Docker Compose runs), `db/`, `unobase.json`. */
  unobase: string;
  /** Its SQL, absolute: `unobase/db/`. */
  db: string;
  /** The project's name: UB_PROJECT_NAME, else the folder name. */
  name: string;
  /** `unobase/.env`, or `.env.example` when there is no `.env` yet (Compose falls back to compose.yaml's defaults). */
  env: Record<string, string>;
  settings: ProjectSettings;
}

export class CliError extends Error {}

/** The folder of Unobase in a project. */
export const UNOBASE = 'unobase';

export const isProject = (dir: string): boolean =>
  existsSync(join(dir, UNOBASE, 'db')) && existsSync(join(dir, UNOBASE, 'compose.yaml'));

/** What a project made by an older version has: what to move, or ''. */
function olderLayout(dir: string): string {
  // 0.5: infra/ (compose.yaml, .env) and db/ side by side. Before: compose.yaml and .env in the project folder.
  if (existsSync(join(dir, 'infra', 'compose.yaml')) && existsSync(join(dir, 'db'))) {
    return ' A project made by 0.5: move db/ and the files of infra/ into unobase/, and unobase.json too (docs/cli.md).';
  }
  if (existsSync(join(dir, 'compose.yaml')) && existsSync(join(dir, 'db'))) {
    return ' A project made before 0.5: move db/, compose.yaml, .env, .env.example and unobase.json into unobase/ (docs/cli.md).';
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
        `Not in a Unobase project: no unobase/db/ and unobase/compose.yaml in ${resolve(start)} or above. ` +
          'Run the command in a project folder, or pass --project <folder>.' +
          olderLayout(resolve(start)),
      );
    }
    dir = parent;
  }
  return loadProject(dir);
}

export function loadProject(dir: string): Project {
  const unobase = join(dir, UNOBASE);
  const envFile = [join(unobase, '.env'), join(unobase, '.env.example')].find((f) => existsSync(f));
  const env = envFile ? parseEnv(readFileSync(envFile, 'utf8')) : {};
  const settingsFile = join(unobase, 'unobase.json');
  let settings: ProjectSettings = {};
  if (existsSync(settingsFile)) {
    try {
      settings = JSON.parse(readFileSync(settingsFile, 'utf8')) as ProjectSettings;
    } catch (e) {
      throw new CliError(`${settingsFile} is not valid JSON: ${(e as Error).message}`);
    }
  }
  return {
    dir,
    unobase,
    db: join(unobase, 'db'),
    name: env['UB_PROJECT_NAME'] || dir.split(/[\\/]/).pop()!,
    env,
    settings,
  };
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
