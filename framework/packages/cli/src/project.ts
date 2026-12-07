/**
 * A Unobase project folder (docs/cli.md): `db/`, and `infra/` with `compose.yaml` and `.env` (Docker Compose
 * runs there), side by side; its `unobase.json` says where the other parts are.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** `unobase.json`: settings the commands can't guess. Every field is optional. */
export interface ProjectSettings {
  /** `unobase api-types`: where to write the TypeScript types, and their names. */
  apiTypes?: {
    out?: string;
    name?: string;
    endpoints?: string;
  };
  /** The backend's folder, which `unobase dev` runs: `backend` by default (`unobase new backend --dir`). */
  backend?: string;
  /** The folder of `compose.yaml` and `.env`: `infra` by default. */
  infra?: string;
}

export interface Project {
  /** The project folder, absolute. */
  dir: string;
  /** Its `infra/` folder, absolute: `compose.yaml` and `.env`, where Docker Compose runs. */
  infra: string;
  /** The project's name: UB_PROJECT_NAME, else the folder name. */
  name: string;
  /** `infra/.env`, or `.env.example` when there is no `.env` yet (Compose falls back to compose.yaml's defaults). */
  env: Record<string, string>;
  settings: ProjectSettings;
}

export class CliError extends Error {}

/** A project's infra folder: unobase.json's `infra`, else `infra/`. */
function infraOf(dir: string): string {
  const settingsFile = join(dir, 'unobase.json');
  let infra: unknown;
  try {
    if (existsSync(settingsFile)) infra = (JSON.parse(readFileSync(settingsFile, 'utf8')) as ProjectSettings).infra;
  } catch {
    // Invalid JSON: loadProject says so.
  }
  return join(dir, typeof infra === 'string' ? infra : 'infra');
}

export const isProject = (dir: string): boolean =>
  existsSync(join(dir, 'db')) && existsSync(join(infraOf(dir), 'compose.yaml'));

/** The project at `start` or in a folder above it. */
export function findProject(start: string): Project {
  let dir = resolve(start);
  while (!isProject(dir)) {
    const parent = dirname(dir);
    if (parent === dir) {
      throw new CliError(
        `Not in a Unobase project: no db/ and infra/compose.yaml in ${resolve(start)} or above. ` +
          'Run the command in a project folder, or pass --project <folder>.' +
          // Before 0.5, compose.yaml and .env were in the project folder itself.
          (existsSync(join(resolve(start), 'compose.yaml'))
            ? ' A project made before 0.5: move compose.yaml, .env and .env.example into infra/ (docs/cli.md).'
            : ''),
      );
    }
    dir = parent;
  }
  return loadProject(dir);
}

export function loadProject(dir: string): Project {
  const infra = infraOf(dir);
  const envFile = [join(infra, '.env'), join(infra, '.env.example')].find((f) => existsSync(f));
  const env = envFile ? parseEnv(readFileSync(envFile, 'utf8')) : {};
  const settingsFile = join(dir, 'unobase.json');
  let settings: ProjectSettings = {};
  if (existsSync(settingsFile)) {
    try {
      settings = JSON.parse(readFileSync(settingsFile, 'utf8')) as ProjectSettings;
    } catch (e) {
      throw new CliError(`${settingsFile} is not valid JSON: ${(e as Error).message}`);
    }
  }
  return { dir, infra, name: env['UB_PROJECT_NAME'] || dir.split(/[\\/]/).pop()!, env, settings };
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
