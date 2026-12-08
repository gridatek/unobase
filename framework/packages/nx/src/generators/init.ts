/**
 * `nx add @unobase/nx` runs it (`nx g @unobase/nx:init`): registers the plugin in nx.json's plugins, once, and adds
 * @unobase/cli, which its targets run, as a dev dependency at the plugin's version when the workspace doesn't have it.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import {
  addDependenciesToPackageJson,
  formatFiles,
  type GeneratorCallback,
  readJson,
  readNxJson,
  type Tree,
  updateNxJson,
} from '@nx/devkit';

export interface InitOptions {
  skipFormat?: boolean;
  keepExistingVersions?: boolean;
  updatePackageScripts?: boolean;
}

const PLUGIN = '@unobase/nx';

/** This plugin's version (its package.json, two folders up from src/generators or dist/generators). */
const VERSION = (
  JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }
).version;

/** Whether the workspace has @unobase/cli: in its package.json, or where Node finds it from its root (a workspace). */
function hasCli(tree: Tree): boolean {
  const pkg = readJson<Record<string, Record<string, string> | undefined>>(tree, 'package.json');
  if (pkg['dependencies']?.['@unobase/cli'] ?? pkg['devDependencies']?.['@unobase/cli']) return true;
  try {
    createRequire(join(tree.root, 'package.json')).resolve('@unobase/cli/package.json');
    return true;
  } catch {
    return false;
  }
}

export async function initGenerator(tree: Tree, options: InitOptions = {}): Promise<GeneratorCallback> {
  const nxJson = readNxJson(tree) ?? {};
  const plugins = nxJson.plugins ?? [];
  const registered = plugins.some((plugin) => (typeof plugin === 'string' ? plugin : plugin.plugin) === PLUGIN);
  if (!registered) {
    nxJson.plugins = [...plugins, PLUGIN];
    updateNxJson(tree, nxJson);
  }
  let install: GeneratorCallback = () => {};
  if (tree.exists('package.json') && !hasCli(tree)) {
    install = addDependenciesToPackageJson(
      tree,
      {},
      { '@unobase/cli': `^${VERSION}` },
      'package.json',
      options.keepExistingVersions,
    );
  }
  if (!options.skipFormat) await formatFiles(tree);
  return install;
}

export default initGenerator;
