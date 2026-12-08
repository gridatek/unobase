/**
 * The versions of a standalone project (docs/backend.md, "Versions"): one of each library for every backend. With npm,
 * the root package.json has them and the backends list everything at `*` (npm installs the root's copy for them).
 * pnpm, Yarn and Bun resolve a `*` on its own (the newest release, never a prerelease), so with them the versions are
 * in a catalog, pnpm-workspace.yaml's, .yarnrc.yml's or package.json's (Bun: `workspaces.catalog`), and the root and
 * the backends list everything at `catalog:`.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { isMap, isScalar, isSeq, parseDocument, type YAMLMap, type YAMLSeq } from 'yaml';

import type { PackageManager } from './package-manager.ts';

/** What a backend (and the root, with a catalog) lists for each library: `*`, or `catalog:`. */
export const versionSpec = (pm: PackageManager) => (pm.name === 'npm' ? '*' : 'catalog:');

/** The project's versions in a catalog: with every package manager but npm. */
export const usesCatalog = (pm: PackageManager) => pm.name !== 'npm';

/** The YAML file with the project's catalog: pnpm-workspace.yaml, .yarnrc.yml; none with npm, nor Bun (package.json). */
export function catalogFile(pm: PackageManager): string | null {
  return pm.name === 'pnpm' ? 'pnpm-workspace.yaml' : pm.name === 'yarn' ? '.yarnrc.yml' : null;
}

/** The same names, each at `spec`. */
export const at = (versions: Record<string, string>, spec: string) =>
  Object.fromEntries(Object.keys(versions).map((name) => [name, spec]));

/**
 * Adds to a YAML file (made when missing): a workspace to `packages` (pnpm), versions to `catalog`, sorted, those
 * missing only (a version there is the builder's). The rest of the file is kept, comments too. True when it changed.
 */
export function addToYaml(
  text: string,
  add: { workspace?: string; catalog?: Record<string, string> },
): { text: string; changed: boolean } {
  const doc = parseDocument(text);
  if (!isMap(doc.contents)) doc.contents = doc.createNode({}) as unknown as typeof doc.contents;
  let changed = false;
  if (add.workspace) {
    if (!isSeq(doc.get('packages'))) doc.set('packages', doc.createNode([]));
    const packages = doc.get('packages') as YAMLSeq;
    if (!packages.items.some((item) => (isScalar(item) ? item.value : item) === add.workspace)) {
      packages.add(add.workspace);
      changed = true;
    }
  }
  if (add.catalog && Object.keys(add.catalog).length > 0) {
    if (!isMap(doc.get('catalog'))) doc.set('catalog', doc.createNode({}));
    const catalog = doc.get('catalog') as YAMLMap;
    for (const [name, range] of Object.entries(add.catalog)) {
      if (!catalog.has(name)) {
        catalog.set(name, range);
        changed = true;
      }
    }
    catalog.items.sort((a, b) =>
      String(isScalar(a.key) ? a.key.value : a.key).localeCompare(String(isScalar(b.key) ? b.key.value : b.key)),
    );
  }
  return { text: doc.toString(), changed };
}

/** Bun's workspaces in package.json: the folders, and the catalog. */
export interface BunWorkspaces {
  packages?: string[];
  catalog?: Record<string, string>;
}

/**
 * Adds to Bun's `workspaces` of a package.json (made an object when it is a list, or missing): a workspace to
 * `packages`, versions to `catalog`, sorted, those missing only (a version there is the builder's). True when it
 * changed.
 */
export function addToBunWorkspaces(
  pkg: { workspaces?: string[] | BunWorkspaces },
  add: { workspace?: string; catalog?: Record<string, string> },
): boolean {
  const before = JSON.stringify(pkg.workspaces);
  const workspaces: BunWorkspaces = Array.isArray(pkg.workspaces)
    ? { packages: pkg.workspaces }
    : { ...(pkg.workspaces ?? {}) };
  if (add.workspace && !(workspaces.packages ?? []).includes(add.workspace)) {
    workspaces.packages = [...(workspaces.packages ?? []), add.workspace];
  }
  if (add.catalog && Object.keys(add.catalog).length > 0) {
    const catalog = { ...add.catalog, ...workspaces.catalog };
    workspaces.catalog = Object.fromEntries(Object.entries(catalog).sort(([a], [b]) => a.localeCompare(b)));
  }
  pkg.workspaces = workspaces;
  return JSON.stringify(pkg.workspaces) !== before;
}

/** {@link addToYaml} on a file of the project: written when it changed. */
export function updateYaml(dir: string, file: string, add: Parameters<typeof addToYaml>[1]): boolean {
  const path = join(dir, file);
  const { text, changed } = addToYaml(existsSync(path) ? readFileSync(path, 'utf8') : '', add);
  if (changed) writeFileSync(path, text);
  return changed;
}
