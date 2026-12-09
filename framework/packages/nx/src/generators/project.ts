/**
 * `nx g @unobase/nx:project apps/shop/unobase` (docs/get-started/cli.md, "Nx"): a project's Unobase folder, from the
 * workspace's root, as `unobase init <folder>` takes it: its last part the folder's name, its parent the project folder.
 * The unobase command makes it: this generator registers the plugin and adds @unobase/cli when they are missing (the init
 * generator), then runs `unobase init <folder>` from the workspace's root, once those are written and installed.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, posix } from 'node:path';

import { type GeneratorCallback, joinPathFragments, logger, normalizePath, type Tree } from '@nx/devkit';

import { initGenerator } from './init.ts';

export interface ProjectOptions {
  /**
   * The Unobase folder, from the workspace's root: apps/shop/unobase (or apps/shop/database). Its parent is the project
   * folder, made if missing. Default: unobase, at the root (as `unobase init` run there).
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

export async function projectGenerator(tree: Tree, options: ProjectOptions): Promise<GeneratorCallback> {
  const directory = normalizePath(options.directory ?? 'unobase').replace(/^(\.\/)+|\/+$/g, '');
  if (!directory || directory === '.' || directory.startsWith('..')) {
    throw new Error(`directory: a folder in the workspace, not "${options.directory}"`);
  }
  const project = posix.dirname(directory);
  const folder = posix.basename(directory);
  if (folder.startsWith('.') || folder === 'node_modules') {
    throw new Error(
      `directory: the unobase commands don't look in node_modules or a folder starting with a dot: "${folder}"`,
    );
  }
  // One Unobase folder per project: the folder with unobase.yaml, whatever its name.
  // The workspace's root is '' to the tree (children of a folder not there: none).
  const at = project === '.' ? '' : project;
  const existing = tree
    .children(at)
    .find((child) => SETTINGS.some((file) => tree.exists(joinPathFragments(at, child, file))));
  if (existing) {
    throw new Error(`${at || "The workspace's root"} has its Unobase folder already: ${existing}/`);
  }
  if (tree.exists(directory)) throw new Error(`${directory} exists already: choose another folder, or move it away.`);
  const install = await initGenerator(tree, { skipFormat: options.skipFormat });
  return async () => {
    await install();
    unobaseInit(tree.root, directory, options);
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

/** `unobase init <directory>` from the workspace's root, with Node, its output shown; then the Nx project it is. */
export function unobaseInit(root: string, directory: string, options: Pick<ProjectOptions, 'name' | 'basePort'>): void {
  const args = [
    'init',
    directory,
    ...(options.name ? ['--name', options.name] : []),
    ...(options.basePort ? ['--base-port', options.basePort] : []),
  ];
  const result = spawnSync(process.execPath, [cliMain(root), ...args], { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`unobase init failed for ${directory}`);
  const file = join(root, directory, 'unobase.yaml');
  const project = existsSync(file) ? /^project:\s*(\S+)/m.exec(readFileSync(file, 'utf8'))?.[1] : undefined;
  if (project) logger.info(`Nx: the project ${project}-unobase (npx nx run ${project}-unobase:up)`);
}

export default projectGenerator;
