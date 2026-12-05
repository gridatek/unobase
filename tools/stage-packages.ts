/**
 * Builds the npm packages @unobase/server and @unobase/cli (released together, one version) into dist-packages/,
 * ready for `npm publish` (docs/cli.md, "Publishing"). Their source package.json files point at the TypeScript,
 * which Node runs in this repository but not from node_modules: the packages get the compiled JavaScript, the
 * framework's spec (server) and the starter SQL (CLI).
 *
 *   node tools/stage-packages.ts          # dist-packages/server, dist-packages/cli
 *   node tools/stage-packages.ts --pack   # and their .tgz files, as npm publish would send them
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { STARTER_SQL } from '../framework/cli/src/create.ts';

const ROOT = join(import.meta.dirname, '..');
const OUT = join(ROOT, 'dist-packages');
const TSC = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');

type Manifest = Record<string, unknown> & { version: string; dependencies?: Record<string, string> };

const read = (dir: string): Manifest => JSON.parse(readFileSync(join(ROOT, dir, 'package.json'), 'utf8'));
const server = read('framework/backend-node');
const cli = read('framework/cli');
if (server.version !== cli.version) {
  throw new Error(
    `@unobase/server is ${server.version} but @unobase/cli is ${cli.version}: they are released together`,
  );
}
const version = server.version;

/** What both npm pages show. */
const common = (directory: string) => ({
  license: 'MIT',
  homepage: 'https://github.com/klagrida/unobase#readme',
  repository: { type: 'git', url: 'git+https://github.com/klagrida/unobase.git', directory },
  bugs: 'https://github.com/klagrida/unobase/issues',
  publishConfig: { access: 'public' },
});

function build(dir: string): void {
  rmSync(join(ROOT, dir, 'dist'), { recursive: true, force: true });
  const result = spawnSync(process.execPath, [TSC, '-p', join(ROOT, dir, 'tsconfig.build.json')], { stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`The build of ${dir} failed`);
}

function stage(dir: string, name: string, manifest: Manifest, copies: [from: string, to: string][]): string {
  const target = join(OUT, name);
  for (const [from, to] of [...copies, [join(ROOT, dir, 'dist'), 'dist'], [join(ROOT, 'LICENSE'), 'LICENSE']]) {
    mkdirSync(dirname(join(target, to)), { recursive: true });
    cpSync(from, join(target, to), { recursive: true });
  }
  cpSync(join(ROOT, dir, 'README.md'), join(target, 'README.md'));
  writeFileSync(join(target, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  return target;
}

rmSync(OUT, { recursive: true, force: true });
build('framework/backend-node');
build('framework/cli');

const { private: _p, devDependencies: _d, exports: _e, ...serverRest } = server;
const serverDir = stage(
  'framework/backend-node',
  'server',
  {
    ...serverRest,
    keywords: ['unobase', 'postgres', 'backend', 'rpc', 'auth', 'hono'],
    ...common('framework/backend-node'),
    exports: {
      './package.json': './package.json',
      '.': { types: './dist/index.d.ts', default: './dist/index.js' },
    },
    files: ['dist', 'spec'],
  },
  [[join(ROOT, 'framework', 'spec'), 'spec']],
);

const { private: _cp, bin: _b, ...cliRest } = cli;
const cliDir = stage(
  'framework/cli',
  'cli',
  {
    ...cliRest,
    keywords: ['unobase', 'postgres', 'cli', 'migrations'],
    ...common('framework/cli'),
    bin: { unobase: './dist/main.js' },
    // Exactly the server released with it: its templates and commands are made for that version.
    dependencies: { ...cli.dependencies, '@unobase/server': version },
    files: ['dist', 'starter'],
  },
  STARTER_SQL.map(([from, to]) => [join(ROOT, 'projects', 'demo', 'db', from), join('starter', 'db', to)]),
);

console.log(`Staged @unobase/server and @unobase/cli ${version}: ${serverDir}, ${cliDir}`);

if (process.argv.includes('--pack')) {
  for (const dir of [serverDir, cliDir]) {
    // Through a shell, where npm is npm.cmd on Windows.
    const npm = spawnSync(`npm pack --pack-destination "${OUT}"`, { cwd: dir, stdio: 'inherit', shell: true });
    if (npm.status !== 0) throw new Error(`npm pack failed in ${dir}`);
  }
}
