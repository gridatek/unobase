/**
 * A Unobase project (docs/get-started/cli.md): a folder with its Unobase folder in it (`unobase/` by default, any name: the one
 * with `unobase.yaml`), like Supabase's `supabase/`: its configuration (`unobase.yaml`, the environments in it or in their own `unobase-<name>.yaml`), the SQL (`db/`) and, optionally, services of its own (`compose.yaml`, on top of the framework's). The rest
 * of the folder is the builder's: backends, frontends. The commands run in the Unobase folder.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { environmentPlace } from '@unobase/core/settings';

import { checkEnvironments, CONFIG_FILES, type Config, localSettings, readConfig } from './config.ts';
import { checkRepositoryPorts, projectPorts } from './ports.ts';
import { CliError } from './errors.ts';

export { CliError } from './errors.ts';

export interface Project {
  /** The project folder, absolute. */
  dir: string;
  /**
   * Its Unobase folder, absolute (`unobase/` by default): `unobase.yaml`, `db/`, its own `compose.yaml`. Docker
   * Compose runs there.
   */
  unobase: string;
  /** Its SQL, absolute: `db/` in the Unobase folder. */
  db: string;
  /** The project's name (unobase.yaml's `project`). */
  name: string;
  /** Its settings: `unobase/unobase.yaml`. */
  config: Config;
  /** Its configuration file, absolute: what its backend reads. */
  configFile: string;
  /**
   * The local environment's settings as variables, as the backend gets them from the files, and the local services'
   * ports: what Docker Compose and the migrations run with.
   */
  env: Record<string, string>;
}

/** The Unobase folder `unobase init` makes. Any name works: the folder with unobase.yaml is the one. */
export const UNOBASE = 'unobase';

const hasSettings = (dir: string) => CONFIG_FILES.some((name) => existsSync(join(dir, name)));

/**
 * The project's Unobase folder in `dir`: its folder with unobase.yaml (or .yml), whatever its name; null if none. Two
 * in one project folder: a CliError, as a command couldn't tell which.
 */
export function unobaseFolder(dir: string): string | null {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const found = entries
    .filter((e) => e.isDirectory() && e.name !== 'node_modules' && !e.name.startsWith('.'))
    .map((e) => join(dir, e.name))
    .filter(hasSettings);
  if (found.length > 1) {
    const names = found.map((f) => `${basename(f)}/`).join(' and ');
    throw new CliError(`${dir} has two folders with unobase.yaml, ${names}: one per project.`);
  }
  return found[0] ?? null;
}

/** A path in the project's Unobase folder, as messages show it: `unobase/unobase.yaml`, `database/db/seeds`… */
export const inFolder = (project: Project, ...path: string[]) => [basename(project.unobase), ...path].join('/');

const OWN_COMPOSE =
  ' Its compose.yaml is the framework\'s now: keep only the services you added, in unobase/compose.yaml (docs/get-started/cli.md, "From an older version").';

/** What a project made by an older version has: what to move, or ''. */
function olderLayout(dir: string): string {
  // Before 0.6: unobase/ with its db/, and .env.example instead of unobase.yaml.
  if (existsSync(join(dir, UNOBASE, 'db')) && !hasSettings(join(dir, UNOBASE))) {
    return ' A project made before 0.6: its settings are in unobase/unobase.yaml now (docs/get-started/configuration.md; unobase init, in another folder, writes one to copy from).';
  }
  // 0.5: infra/ (compose.yaml, .env) and db/ side by side. Before: compose.yaml and .env in the project folder.
  if (existsSync(join(dir, 'infra', 'compose.yaml')) && existsSync(join(dir, 'db'))) {
    return ` A project made by 0.5: move db/ into unobase/, its settings into unobase/unobase.yaml.${OWN_COMPOSE}`;
  }
  if (existsSync(join(dir, 'compose.yaml')) && existsSync(join(dir, 'db'))) {
    return ` A project made before 0.5: move db/ into unobase/, its settings into unobase/unobase.yaml.${OWN_COMPOSE}`;
  }
  return '';
}

/**
 * The folder the command is for: the one it runs in when it has the unobase.yaml (Nx, an npm script, typed in a
 * subfolder of it). Else the one it was typed in: npx in npm workspaces runs it in the package's folder, above that
 * one, which INIT_CWD keeps; INIT_CWD when it is below the folder the command runs in (a script that cds elsewhere
 * runs where it cds to).
 */
export function typedFolder(cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  const here = resolve(cwd);
  if (hasSettings(here)) return here;
  const typed = env['INIT_CWD'] ? relative(here, resolve(env['INIT_CWD'])) : '';
  const below = typed && typed !== '..' && !typed.startsWith(`..${sep}`) && !isAbsolute(typed);
  return below ? join(here, typed) : here;
}

/**
 * The project whose Unobase folder is `cwd`: the folder the command runs in has the unobase.yaml, nothing is searched
 * (no folder above, no folder below). Its project folder is the one above.
 */
export function findProject(cwd: string, env: NodeJS.ProcessEnv = process.env): Project {
  const unobase = typedFolder(cwd, env);
  if (hasSettings(unobase)) {
    // One per project: a copy next to it would be the same project (its name), its containers and its database.
    const dir = dirname(unobase);
    // Two folders the search sees: unobaseFolder refuses. One: it must be this folder, compared as a folder, not as
    // a path (cd UNOBASE on Windows and macOS, a link to it), else this one is a copy the search skips (.backup/).
    const found = unobaseFolder(dir);
    if (found && !sameFolder(found, unobase)) {
      throw new CliError(
        `${dir} has two folders with unobase.yaml, ${basename(unobase)}/ and ${basename(found)}/: one per project.`,
      );
    }
    return load(dir, unobase);
  }
  // The project folder instead (or another one): say where to go.
  let below: string | null = null;
  try {
    below = unobaseFolder(unobase);
  } catch {
    // Two folders with unobase.yaml: no hint.
  }
  // pnpm exec runs its command in the package's folder (the project's), whatever folder it was typed in.
  if (env['npm_command'] === 'exec' && env['npm_config_user_agent']?.startsWith('pnpm/')) {
    throw new CliError(
      `pnpm exec runs the command in the package's folder (${unobase}), not in the one you typed it in: run npx ` +
        `unobase in ${below ? `${basename(below)}/` : 'the Unobase folder'}.`,
    );
  }
  const hint = below
    ? ` It is in ${basename(below)}/: cd ${basename(below)}, then run it again.`
    : olderLayout(unobase) || olderLayout(dirname(unobase));
  throw new CliError(
    `No unobase.yaml in ${unobase}: run the command in the project's Unobase folder (unobase/ by default), the ` +
      `one with unobase.yaml.${hint}`,
  );
}

/** Whether two paths are the same folder: its device and inode, whatever the letters' case or the links. */
function sameFolder(a: string, b: string): boolean {
  const [x, y] = [statSync(a, { bigint: true }), statSync(b, { bigint: true })];
  return x.dev === y.dev && x.ino === y.ino;
}

/** The project in `dir`: its unobase.yaml read and checked, its local settings read. */
export function loadProject(dir: string): Project {
  const unobase = unobaseFolder(dir);
  if (!unobase) {
    throw new CliError(
      `${dir}: unobase.yaml is missing: the project's settings, in its Unobase folder (unobase/ by default), next to ` +
        `db/ (docs/get-started/configuration.md).${olderLayout(dir)}`,
    );
  }
  return load(dir, unobase);
}

/** The project in `dir` whose Unobase folder is `unobase`. */
function load(dir: string, unobase: string): Project {
  const config = readConfig(unobase);
  const db = join(unobase, 'db');
  checkEnvironments(config, db);
  const env = localSettings(config);
  const root = workspaceRoot(dir);
  if (root && resolve(dir).startsWith(resolve(root, 'projects'))) {
    checkRepositoryPorts(
      dir,
      projectPorts(env),
      join(root, 'projects'),
      environmentPlace(config, 'local', (file) => join(unobase, file)),
    );
  }
  return { dir, unobase, db, name: config.project, config, configFile: join(unobase, config.file), env };
}

/** The Unobase repository's root (it has framework/packages/core) at or above `dir`; null elsewhere. */
export function workspaceRoot(dir: string): string | null {
  for (let current = resolve(dir); ; current = dirname(current)) {
    if (existsSync(join(current, 'framework', 'packages', 'core', 'package.json'))) return current;
    if (dirname(current) === current) return null;
  }
}
