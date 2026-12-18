/**
 * Every TypeScript project of the repository is typechecked. Nx's inferred `typecheck` (`@nx/js/typescript`, nx.json)
 * can't build a tsconfig with `noEmit: true`, or one referring to such a tsconfig: it turns the target into an `echo`
 * that passes and checks nothing. Such a project defines its own, `tsc -p tsconfig.json`, in its project.json.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { test } from 'node:test';

import ts from 'typescript';

const REPO = resolve(import.meta.dirname, '../../../..');
const SKIP = new Set(['node_modules', 'dist', 'out-tsc', 'test-results', 'playwright-report']);

/** The repository's tsconfig files, but in dependencies, builds and hidden folders. */
function tsconfigs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIP.has(entry.name) || entry.name.startsWith('.')) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return tsconfigs(path);
    return /^tsconfig.*\.json$/.test(entry.name) ? [path] : [];
  });
}

test("a project whose tsconfig has noEmit runs tsc in its own typecheck target, not Nx's disabled one", () => {
  const unchecked: string[] = [];
  for (const root of ['framework', 'projects', 'website']) {
    for (const file of tsconfigs(resolve(REPO, root))) {
      const { config } = ts.readConfigFile(file, ts.sys.readFile);
      if (config?.compilerOptions?.noEmit !== true) continue;
      const project = join(file, '..', 'project.json');
      const typecheck = existsSync(project)
        ? (JSON.parse(readFileSync(project, 'utf8')) as { targets?: Record<string, { options?: { command?: string } }> })
            .targets?.typecheck
        : undefined;
      if (!/^tsc -p tsconfig\.json/.test(typecheck?.options?.command ?? '')) {
        unchecked.push(relative(REPO, file).replaceAll('\\', '/'));
      }
    }
  }
  assert.deepEqual(unchecked, []);
});

test("each project's declarations in a folder of its own: a shared outDir has one frontend's api-types.d.ts read for another's", () => {
  const byOutDir = new Map<string, string[]>();
  for (const root of ['framework', 'projects', 'website']) {
    for (const file of tsconfigs(resolve(REPO, root))) {
      const { config } = ts.readConfigFile(file, ts.sys.readFile);
      const outDir = config?.compilerOptions?.outDir as string | undefined;
      if (!outDir) continue;
      const project = relative(REPO, join(file, '..')).replaceAll('\\', '/');
      const dir = relative(REPO, resolve(file, '..', outDir)).replaceAll('\\', '/');
      byOutDir.set(dir, [...new Set([...(byOutDir.get(dir) ?? []), project])]);
    }
  }
  const shared = [...byOutDir].filter(([, projects]) => projects.length > 1).map(([dir, projects]) => `${dir}: ${projects.join(', ')}`);
  assert.deepEqual(shared, []);
});
