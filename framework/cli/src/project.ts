/**
 * A Unobase project folder: `compose.yaml` and `db/` side by side (docs/cli.md), with its `.env` and optional
 * `unobase.json`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** `unobase.json`: settings the commands can't guess. Every field is optional. */
export interface ProjectSettings {
  /** The backend `unobase dev` runs: `node` (backend-node/) or `java` (backend/). Guessed when only one exists. */
  backend?: 'node' | 'java';
  /** `unobase api-types`: where to write the TypeScript types, and their names. */
  apiTypes?: {
    out?: string;
    name?: string;
    endpoints?: string;
  };
}

export interface Project {
  /** The project folder, absolute. */
  dir: string;
  /** The project's name: UB_PROJECT_NAME, else the folder name. */
  name: string;
  /** `.env`, or `.env.example` when there is no `.env` yet (Compose falls back to the defaults in compose.yaml). */
  env: Record<string, string>;
  settings: ProjectSettings;
}

export class CliError extends Error {}

export const isProject = (dir: string): boolean => existsSync(join(dir, 'compose.yaml')) && existsSync(join(dir, 'db'));

/** The project at `start` or in a folder above it. */
export function findProject(start: string): Project {
  let dir = resolve(start);
  while (!isProject(dir)) {
    const parent = dirname(dir);
    if (parent === dir) {
      throw new CliError(
        `Not in a Unobase project: no compose.yaml and db/ folder in ${resolve(start)} or above. ` +
          'Run the command in a project folder, or pass --project <folder>.',
      );
    }
    dir = parent;
  }
  return loadProject(dir);
}

export function loadProject(dir: string): Project {
  const envFile = [join(dir, '.env'), join(dir, '.env.example')].find((f) => existsSync(f));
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
  return { dir, name: env['UB_PROJECT_NAME'] || dir.split(/[\\/]/).pop()!, env, settings };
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

/** The backend `unobase dev` runs. */
export function chooseBackend(project: Project, requested?: string): 'node' | 'java' {
  const choice = requested ?? project.settings.backend;
  if (choice !== undefined) {
    if (choice !== 'node' && choice !== 'java') {
      throw new CliError(`The backend must be node or java, got: ${choice}`);
    }
    return choice;
  }
  const node = existsSync(join(project.dir, 'backend-node', 'package.json'));
  const java = existsSync(join(project.dir, 'backend', 'pom.xml'));
  if (node && java) {
    throw new CliError(
      'This project has both backends: pass --backend node or --backend java, or set "backend" in unobase.json.',
    );
  }
  if (node) return 'node';
  if (java) return 'java';
  throw new CliError('This project has no backend: no backend-node/package.json nor backend/pom.xml.');
}

/** The Unobase repository's root (it has tools/mvnw.mjs) at or above `dir`; null elsewhere. */
export function workspaceRoot(dir: string): string | null {
  for (let current = resolve(dir); ; current = dirname(current)) {
    if (existsSync(join(current, 'tools', 'mvnw.mjs'))) return current;
    if (dirname(current) === current) return null;
  }
}
