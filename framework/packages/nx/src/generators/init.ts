/**
 * `nx add @unobase/nx` runs it (`nx g @unobase/nx:init`): registers the plugin in nx.json's plugins, once. Nothing to
 * install: nx add did.
 */
import { formatFiles, readNxJson, type Tree, updateNxJson } from '@nx/devkit';

export interface InitOptions {
  skipFormat?: boolean;
  keepExistingVersions?: boolean;
  updatePackageScripts?: boolean;
}

const PLUGIN = '@unobase/nx';

export async function initGenerator(tree: Tree, options: InitOptions = {}): Promise<void> {
  const nxJson = readNxJson(tree) ?? {};
  const plugins = nxJson.plugins ?? [];
  const registered = plugins.some((plugin) => (typeof plugin === 'string' ? plugin : plugin.plugin) === PLUGIN);
  if (!registered) {
    nxJson.plugins = [...plugins, PLUGIN];
    updateNxJson(tree, nxJson);
  }
  if (!options.skipFormat) await formatFiles(tree);
}

export default initGenerator;
