/**
 * `nx g @unobase/nx:project packages/my-app` (docs/get-started/cli.md, "Nx"): a project's unobase/ folder, from the workspace's
 * root. The unobase command makes it: this generator registers the plugin and adds @unobase/cli when they are missing
 * (the init generator), then runs `unobase init` in the folder, once those are written and installed.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { type GeneratorCallback, joinPathFragments, logger, normalizePath, type Tree } from '@nx/devkit';

import { initGenerator } from './init.ts';

export interface ProjectOptions {
  /** The project's folder, from the workspace's root: packages/my-app. Made if missing. */
  directory: string;
  /** unobase init's --name: else the folder's package.json name, else the folder's name. */
  name?: string;
  /** unobase init's --base-port: the first port of its block of 100 (10700); else the next free block. */
  basePort?: string;
  skipFormat?: boolean;
}

export async function projectGenerator(tree: Tree, options: ProjectOptions): Promise<GeneratorCallback> {
  const directory = normalizePath(options.directory).replace(/^\.\/|\/$/g, '');
  if (!directory || directory.startsWith('..'))
    throw new Error(`directory: a folder in the workspace, not "${options.directory}"`);
  if (tree.exists(joinPathFragments(directory, 'unobase'))) throw new Error(`${directory}/unobase already exists`);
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

/** `unobase init` in the folder, with Node, its output shown; then the Nx project it is. */
export function unobaseInit(root: string, directory: string, options: Pick<ProjectOptions, 'name' | 'basePort'>): void {
  const dir = join(root, directory);
  mkdirSync(dir, { recursive: true });
  const args = [
    'init',
    ...(options.name ? ['--name', options.name] : []),
    ...(options.basePort ? ['--base-port', options.basePort] : []),
  ];
  const result = spawnSync(process.execPath, [cliMain(root), ...args], { cwd: dir, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`unobase init failed in ${directory}`);
  const file = join(dir, 'unobase', 'unobase.yaml');
  const project = existsSync(file) ? /^project:\s*(\S+)/m.exec(readFileSync(file, 'utf8'))?.[1] : undefined;
  if (project) logger.info(`Nx: the project ${project}-unobase (npx nx run ${project}-unobase:up)`);
}

export default projectGenerator;
