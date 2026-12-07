/**
 * Builds the npm packages of the backend (@unobase/core, the pieces, the framework adapters) and @unobase/cli, released
 * together with one version, into dist-packages/, ready for `npm publish` (docs/cli.md, "Publishing"). Their source
 * package.json files point at the TypeScript, which Node runs in this repository but not from node_modules: the
 * packages get the compiled JavaScript, and core the framework's SQL, openapi the framework's spec.
 *
 *   node tools/stage-packages.ts          # dist-packages/<package>
 *   node tools/stage-packages.ts --pack   # and their .tgz files, as npm publish would send them
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const OUT = join(ROOT, 'dist-packages');
const TSC = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');

/**
 * The packages, in the order they are built and published: each after the ones it depends on. A package's build reads
 * the types of the others from their dist/ (tsconfig.build.json's paths).
 */
const PACKAGES = [
  'core',
  'auth',
  'rpc',
  'storage',
  'realtime',
  'jobs',
  'email',
  'openapi',
  'admin',
  'hono',
  'express',
  'fastify',
  'cli',
] as const;

/** What each package has besides its compiled JavaScript: [from the repository, to the package]. */
const EXTRAS: Partial<Record<(typeof PACKAGES)[number], [string, string][]>> = {
  core: [[join(ROOT, 'framework', 'sql'), 'sql']],
  openapi: [[join(ROOT, 'framework', 'spec'), 'spec']],
};

const KEYWORDS: Partial<Record<(typeof PACKAGES)[number], string[]>> = {
  cli: ['cli', 'migrations'],
};

type Manifest = Record<string, unknown> & { version: string; dependencies?: Record<string, string> };

const read = (name: string): Manifest =>
  JSON.parse(readFileSync(join(ROOT, 'framework', 'packages', name, 'package.json'), 'utf8'));
const manifests = Object.fromEntries(PACKAGES.map((name) => [name, read(name)])) as Record<string, Manifest>;
const version = manifests['cli']!.version;
for (const name of PACKAGES) {
  if (manifests[name]!.version !== version) {
    throw new Error(
      `@unobase/${name} is ${manifests[name]!.version} but @unobase/cli is ${version}: they are released together`,
    );
  }
}

/** What every npm page shows. */
const common = (name: string) => ({
  license: 'MIT',
  homepage: 'https://github.com/klagrida/unobase#readme',
  repository: { type: 'git', url: 'git+https://github.com/klagrida/unobase.git', directory: `framework/packages/${name}` },
  bugs: 'https://github.com/klagrida/unobase/issues',
  publishConfig: { access: 'public' },
});

function build(name: string): void {
  const dir = join(ROOT, 'framework', 'packages', name);
  rmSync(join(dir, 'dist'), { recursive: true, force: true });
  const result = spawnSync(process.execPath, [TSC, '-p', join(dir, 'tsconfig.build.json')], { stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`The build of framework/packages/${name} failed`);
}

/**
 * The released dependencies: the other @unobase packages, from this version on (`^`), so that one can be updated
 * without the others. The libraries they use are peer dependencies: their versions are the builder's (docs/backend.md,
 * "Versions").
 */
function dependencies(deps: Record<string, string> = {}): Record<string, string> {
  return Object.fromEntries(
    Object.entries(deps).map(([dep, range]) => [dep, dep.startsWith('@unobase/') ? `^${version}` : range]),
  );
}

function stage(name: (typeof PACKAGES)[number]): string {
  const dir = join(ROOT, 'framework', 'packages', name);
  const target = join(OUT, name);
  const extras = EXTRAS[name] ?? [];
  for (const [from, to] of [...extras, [join(dir, 'dist'), 'dist'], [join(ROOT, 'LICENSE'), 'LICENSE']] as const) {
    mkdirSync(dirname(join(target, to)), { recursive: true });
    cpSync(from, join(target, to), { recursive: true });
  }
  cpSync(join(dir, 'README.md'), join(target, 'README.md'));
  const { private: _p, devDependencies: _d, exports: _e, bin: _b, ...rest } = manifests[name]!;
  const manifest =
    name === 'cli'
      ? { ...rest, bin: { unobase: './dist/main.js' } }
      : {
          ...rest,
          exports: {
            './package.json': './package.json',
            '.': { types: './dist/index.d.ts', default: './dist/index.js' },
          },
        };
  writeFileSync(
    join(target, 'package.json'),
    JSON.stringify(
      {
        ...manifest,
        keywords: ['unobase', 'postgres', ...(KEYWORDS[name] ?? (name === 'core' ? ['backend'] : ['backend', name]))],
        ...common(name),
        dependencies: dependencies(manifests[name]!.dependencies),
        files: ['dist', ...extras.map(([, to]) => to)],
      },
      null,
      2,
    ) + '\n',
  );
  return target;
}

rmSync(OUT, { recursive: true, force: true });
const staged: string[] = [];
for (const name of PACKAGES) {
  build(name);
  staged.push(stage(name));
}
console.log(`Staged ${PACKAGES.map((name) => `@unobase/${name}`).join(', ')} ${version} in ${OUT}`);

if (process.argv.includes('--pack')) {
  for (const dir of staged) {
    // Through a shell, where npm is npm.cmd on Windows.
    const npm = spawnSync(`npm pack --pack-destination "${OUT}"`, { cwd: dir, stdio: 'inherit', shell: true });
    if (npm.status !== 0) throw new Error(`npm pack failed in ${dir}`);
  }
}
