/**
 * `nx g @unobase/nx:project [<folder>]` (docs/get-started/cli.md, "Nx"): the path read as Nx's own generators read it,
 * from the folder it runs in unless it starts with that folder; its last part the Unobase folder's name, its parent the
 * project folder. The generator makes the folder (unobase init makes none): it registers the plugin and adds @unobase/cli
 * when they are missing (the init generator), then, once those are written and installed, makes the folder and runs
 * `unobase init` in it.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, posix, relative } from 'node:path';

import { type GeneratorCallback, joinPathFragments, logger, normalizePath, type Tree } from '@nx/devkit';

import { initGenerator } from './init.ts';

export interface ProjectOptions {
  /**
   * The Unobase folder, from the folder the generator runs in: apps/shop/unobase from the root, unobase in apps/shop.
   * Its parent is the project folder, made if missing. Default: unobase.
   */
  directory?: string;
  /** unobase init's --name: else the project folder's package.json name, else its name. */
  name?: string;
  /** unobase init's --base-port: the first port of its block of 100 (10700); else the next free block. */
  basePort?: string;
  skipFormat?: boolean;
}

/** What makes a folder the Unobase folder (as the unobase command finds it). */
const SETTINGS = ['unobase.yaml', 'unobase.yml'];

const EXISTS = 'exists already: choose another folder, or move it away.';

/**
 * The folder the generator runs in, from the workspace's root ('' at the root): as Nx's own generators read it, INIT_CWD
 * (npm and npx set it) else the process's.
 */
export function currentFolder(root: string): string {
  for (const dir of [process.env['INIT_CWD'], process.cwd()]) {
    if (!dir) continue;
    const inside = relative(root, dir);
    if (!inside.startsWith('..') && !isAbsolute(inside)) return normalizePath(inside);
  }
  return '';
}

export async function projectGenerator(tree: Tree, options: ProjectOptions): Promise<GeneratorCallback> {
  const cwd = currentFolder(tree.root);
  const folderPath =
    normalizePath(options.directory ?? 'unobase')
      .replace(/^(\.\/)+/, '')
      .replace(/\/+$/, '') || '.';
  // As Nx's own generators read it (@nx/devkit's determineProjectNameAndRootOptions, used by @nx/js:library…): from the
  // folder the generator runs in, unless the path is that folder or starts with it, from the root then.
  const fromRoot = cwd !== '' && (folderPath === cwd || folderPath.startsWith(`${cwd}/`));
  const directory = (fromRoot ? folderPath : posix.join(cwd, folderPath)).replace(/\/+$/, '');
  /** A path as messages show it: from the folder the generator runs in, `.` for that folder. */
  const shown = (path: string) => posix.relative(`/${cwd}`, `/${path === '.' ? '' : path}`) || '.';
  if (directory.startsWith('..')) throw new Error(`${folderPath} is outside the workspace: Nx writes its files in it.`);
  // The root itself (as `unobase init .` there): there already.
  if (directory === '.') throw new Error(`${shown('.')} ${EXISTS}`);
  const project = posix.dirname(directory);
  const folder = posix.basename(directory);
  if (folder.startsWith('.') || folder === 'node_modules') {
    throw new Error(
      `${folder}: the commands look for unobase.yaml in the project's folders, not in node_modules or a folder starting ` +
        'with a dot; choose another name.',
    );
  }
  // One Unobase folder per project: the folder with unobase.yaml, whatever its name.
  // The workspace's root is '' to the tree (children of a folder not there: none).
  const at = project === '.' ? '' : project;
  const existing = tree
    .children(at)
    .flatMap((child) => SETTINGS.map((file) => `${child}/${file}`))
    .find((file) => tree.exists(joinPathFragments(at, file)));
  if (existing) {
    // The project's path once: its file from there (database/unobase.yaml).
    const label = at === cwd ? 'This folder' : shown(at);
    throw new Error(`${label} is a Unobase project already: ${existing} (one unobase.yaml per project).`);
  }
  if (tree.exists(directory)) throw new Error(`${shown(directory)} ${EXISTS}`);
  const install = await initGenerator(tree, { skipFormat: options.skipFormat });
  return async () => {
    await install();
    // The folder, then unobase init in it; its path as typed, from the folder the generator runs in.
    unobaseInit(tree.root, directory, shown(directory), options);
  };
}

/** Where the unobase command is: @unobase/cli as Node finds it from the workspace's root, else from this plugin. */
function cliMain(root: string): string {
  for (const from of [join(root, 'package.json'), import.meta.filename]) {
    try {
      const manifest = createRequire(from).resolve('@unobase/cli/package.json');
      const bin = (JSON.parse(readFileSync(manifest, 'utf8')) as { bin: { unobase: string } }).bin.unobase;
      return join(dirname(manifest), bin);
    } catch {
      // Not from there.
    }
  }
  throw new Error('@unobase/cli is not installed: npm install -D @unobase/cli (or nx add @unobase/nx)');
}

/**
 * The Unobase folder `directory` (from the workspace's root, made with its parents), then `unobase init` in it, with
 * Node, its output shown; then the Nx project it is. `shown`: the folder as messages name it.
 */
export function unobaseInit(
  root: string,
  directory: string,
  shown: string,
  options: Pick<ProjectOptions, 'name' | 'basePort'>,
): void {
  const args = [
    'init',
    ...(options.name ? ['--name', options.name] : []),
    ...(options.basePort ? ['--base-port', options.basePort] : []),
  ];
  const unobase = join(root, directory);
  mkdirSync(unobase, { recursive: true });
  const result = spawnSync(process.execPath, [cliMain(root), ...args], { cwd: unobase, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`unobase init failed for ${shown}`);
  const file = join(unobase, 'unobase.yaml');
  const project = existsSync(file) ? /^project:\s*(\S+)/m.exec(readFileSync(file, 'utf8'))?.[1] : undefined;
  if (project) logger.info(`Nx: the project ${project}-unobase (npx nx run ${project}-unobase:up)`);
}

export default projectGenerator;
