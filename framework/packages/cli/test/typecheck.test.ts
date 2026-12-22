/**
 * Every TypeScript project of the repository is typechecked. Nx's inferred `typecheck` (`@nx/js/typescript`, nx.json)
 * can't build a tsconfig with `noEmit: true`, or one referring to such a tsconfig: it turns the target into an `echo`
 * that passes and checks nothing. Such a project defines its own, `tsc -p tsconfig.json`, in its project.json. And every
 * .ts file is in one of them: a new folder without a tsconfig, or one left out of it, would never be checked. CI runs
 * them all.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';

import ts from 'typescript';
import { parse } from 'yaml';

const REPO = resolve(import.meta.dirname, '../../../..');
const ROOTS = ['framework', 'projects', 'tools', 'website'];
const SKIP = new Set(['node_modules', 'dist', 'out-tsc', 'test-results', 'playwright-report']);

/** The repository's files with this name, but in dependencies, builds and hidden folders. */
function files(dir: string, name: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIP.has(entry.name) || entry.name.startsWith('.')) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path, name);
    return name.test(entry.name) ? [path] : [];
  });
}

const tsconfigs = (dir: string): string[] => files(dir, /^tsconfig.*\.json$/);
const inRepo = (file: string): string => relative(REPO, file).replaceAll('\\', '/');

/** The files a tsconfig checks: its own, and those of the configs it references. */
function checkedBy(config: string, seen: Set<string>): string[] {
  if (seen.has(config)) return [];
  seen.add(config);
  const parsed = ts.getParsedCommandLineOfConfigFile(config, {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (d) => assert.fail(`${inRepo(config)}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`),
  });
  assert.ok(parsed, inRepo(config));
  const references = (parsed.projectReferences ?? []).flatMap((ref) => checkedBy(resolve(ts.resolveProjectReferencePath(ref)), seen));
  return [...parsed.fileNames.map((file) => resolve(file)), ...references];
}

test("a project whose tsconfig has noEmit runs tsc in its own typecheck target, not Nx's disabled one", () => {
  const unchecked: string[] = [];
  for (const root of ROOTS) {
    for (const file of tsconfigs(resolve(REPO, root))) {
      const { config } = ts.readConfigFile(file, ts.sys.readFile);
      if (config?.compilerOptions?.noEmit !== true) continue;
      const project = join(file, '..', 'project.json');
      const typecheck = existsSync(project)
        ? (JSON.parse(readFileSync(project, 'utf8')) as { targets?: Record<string, { options?: { command?: string } }> })
            .targets?.typecheck
        : undefined;
      if (!/^tsc -p tsconfig\.json/.test(typecheck?.options?.command ?? '')) {
        unchecked.push(inRepo(file));
      }
    }
  }
  assert.deepEqual(unchecked, []);
});

test('every .ts file is in a tsconfig.json, or in a config it references: the ones the typecheck targets run', () => {
  const seen = new Set<string>();
  const checked = new Set(
    ROOTS.flatMap((root) => files(resolve(REPO, root), /^tsconfig\.json$/)).flatMap((config) => checkedBy(config, seen)),
  );
  const unchecked = ROOTS.flatMap((root) => files(resolve(REPO, root), /(?<!\.d)\.ts$/)).filter((file) => !checked.has(file));
  assert.deepEqual(unchecked.map(inRepo), []);
});

test("temporary folders are made in the system's: in the repository, the tests reading it meet them half deleted", () => {
  const inside = ROOTS.flatMap((root) => files(resolve(REPO, root), /\.ts$/)).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/\bmkdtemp(?:Sync)?\((?!join\(tmpdir\(\), )[^\n]*/g)].map(([call]) => `${inRepo(file)}: ${call}`),
  );
  assert.deepEqual(inside, []);
});

test('CI builds, typechecks and tests every project: run-many without a list, which would forget the next one', () => {
  const ci = parse(readFileSync(join(REPO, '.github/workflows/ci.yml'), 'utf8')) as {
    jobs: Record<string, { steps: { run?: string }[] }>;
  };
  const everyProject = Object.values(ci.jobs)
    .flatMap((job) => job.steps)
    .flatMap((step) => (step.run ?? '').split('\n'))
    .filter((line) => line.includes('nx run-many') && !/ (-p|--projects|--exclude)[ =]/.test(line))
    .flatMap((line) => / -t((?: [a-z][a-z-]*)+)/.exec(line)?.[1]?.trim().split(' ') ?? []);
  const missing = ['build', 'typecheck', 'test', 'integration-test'].filter((target) => !everyProject.includes(target));
  assert.deepEqual(missing, []);
});

test("each project's declarations in a folder of its own: a shared outDir has one frontend's types.d.ts read for another's", () => {
  const byOutDir = new Map<string, string[]>();
  for (const root of ROOTS) {
    for (const file of tsconfigs(resolve(REPO, root))) {
      const { config } = ts.readConfigFile(file, ts.sys.readFile);
      const outDir = config?.compilerOptions?.outDir as string | undefined;
      if (!outDir) continue;
      const project = inRepo(dirname(file));
      const dir = inRepo(resolve(file, '..', outDir));
      byOutDir.set(dir, [...new Set([...(byOutDir.get(dir) ?? []), project])]);
    }
  }
  const shared = [...byOutDir].filter(([, projects]) => projects.length > 1).map(([dir, projects]) => `${dir}: ${projects.join(', ')}`);
  assert.deepEqual(shared, []);
});
