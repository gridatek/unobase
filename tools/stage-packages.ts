/**
 * Builds every npm package of Unobase, released together with one version, into dist-packages/, ready for `npm publish`
 * (docs/get-started/cli.md, "Publishing"): the client (@unobase/client), the backend (@unobase/core, the pieces, the framework
 * adapters), the admin (@unobase/admin-backend), @unobase/cli and the Nx plugin (@unobase/nx). The backend's source package.json files point at the
 * TypeScript, which Node runs in this repository but not from node_modules: those packages get the compiled JavaScript,
 * and core the framework's SQL, openapi the framework's spec, admin the admin frontend's build. The client's
 * package.json is the published one already.
 *
 *   node tools/stage-packages.ts          # dist-packages/<package>
 *   node tools/stage-packages.ts --pack   # and their .tgz files, as npm publish would send them
 *   node tools/stage-packages.ts --pack --version 0.4.0-test.1
 *       # another version than the package.json files' (a test version, by the release run by hand): every package's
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
  'client',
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
  'admin-backend',
  'cli',
  'nx',
] as const;

type Name = (typeof PACKAGES)[number];

/** A package's folder: framework/packages/<name>, or framework/apps/<name> for the framework's app. */
const relativeDir = (name: Name) =>
  name === 'admin-backend' ? `framework/apps/${name}` : `framework/packages/${name}`;
const dirOf = (name: Name) => join(ROOT, relativeDir(name));

/** What each package has besides its compiled JavaScript: [from the repository, to the package]. */
const EXTRAS: Partial<Record<Name, [string, string][]>> = {
  core: [[join(dirOf('core'), 'sql'), 'sql']],
  // The services of every project (compose.yaml), which the unobase command runs; the schemas of unobase.yaml and unobase-<name>.yaml.
  cli: [
    [join(dirOf('cli'), 'compose'), 'compose'],
    [join(dirOf('cli'), 'config.schema.json'), 'config.schema.json'],
    [join(dirOf('cli'), 'environment.schema.json'), 'environment.schema.json'],
  ],
  openapi: [[join(dirOf('openapi'), 'spec'), 'spec']],
  // The init generator's options (nx add @unobase/nx runs it); generators.json is written by stage(), pointing at dist/.
  nx: [[join(dirOf('nx'), 'generators'), 'generators']],
  // The admin frontend's build (nx build admin-frontend, below), which the admin piece serves at /admin/.
  admin: [[join(ROOT, 'framework', 'packages', 'admin', 'app'), 'app']],
};

const KEYWORDS: Partial<Record<Name, string[]>> = {
  cli: ['cli', 'migrations'],
  'admin-backend': ['admin'],
  nx: ['nx', 'nx-plugin'],
};

/** The libraries' versions in this repository: the root package.json's (a workspace lists them at `*`). */
const rootManifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as Manifest & {
  devDependencies?: Record<string, string>;
};
const ROOT_VERSIONS = { ...rootManifest.devDependencies, ...rootManifest.dependencies };

type Manifest = Record<string, unknown> & { version: string; dependencies?: Record<string, string> };

const read = (name: Name): Manifest => JSON.parse(readFileSync(join(dirOf(name), 'package.json'), 'utf8'));
const manifests = Object.fromEntries(PACKAGES.map((name) => [name, read(name)])) as Record<string, Manifest>;
const repositoryVersion = manifests['cli']!.version;
for (const name of PACKAGES) {
  if (manifests[name]!.version !== repositoryVersion) {
    throw new Error(
      `@unobase/${name} is ${manifests[name]!.version} but @unobase/cli is ${repositoryVersion}: they are released together`,
    );
  }
}
/** The version staged: the package.json files', or --version's; @unobase dependencies follow it (`^`). */
const versionFlag = process.argv.indexOf('--version');
const version = versionFlag === -1 ? repositoryVersion : (process.argv[versionFlag + 1] ?? '');
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`--version: not a version: "${version}"`);
for (const name of PACKAGES) manifests[name]!.version = version;

/** What every npm page shows. */
const common = (name: Name) => ({
  license: 'MIT',
  homepage: 'https://github.com/klagrida/unobase#readme',
  repository: { type: 'git', url: 'git+https://github.com/klagrida/unobase.git', directory: relativeDir(name) },
  bugs: 'https://github.com/klagrida/unobase/issues',
  publishConfig: { access: 'public' },
});

function build(name: Name): void {
  const dir = dirOf(name);
  rmSync(join(dir, 'dist'), { recursive: true, force: true });
  // The client builds as the frontends use it (nx build client): tsconfig.lib.json.
  const args =
    name === 'client'
      ? ['--build', join(dir, 'tsconfig.lib.json'), '--force']
      : ['-p', join(dir, 'tsconfig.build.json')];
  const result = spawnSync(process.execPath, [TSC, ...args], { stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`The build of ${relativeDir(name)} failed`);
}

/** The admin frontend, into framework/packages/admin/app: Nx and Angular, through a shell (npx.cmd on Windows). */
function buildAdminFrontend(): void {
  const result = spawnSync('npx nx build admin-frontend --output-style=static', {
    cwd: ROOT,
    stdio: 'inherit',
    shell: true,
  });
  if (result.status !== 0) throw new Error('The build of framework/apps/admin-frontend failed');
}

/**
 * The released dependencies: the other @unobase packages, from this version on (`^`), so that one can be updated
 * without the others. The libraries a package uses are peer dependencies: their versions are the builder's
 * (docs/get-started/backend.md, "Versions"). The admin backend, an app, has its own: the ones tested here (the root's).
 */
function dependencies(deps: Record<string, string> = {}): Record<string, string> {
  return Object.fromEntries(
    Object.entries(deps).map(([dep, range]) => {
      if (dep.startsWith('@unobase/')) return [dep, `^${version}`];
      if (range !== '*') return [dep, range];
      const tested = ROOT_VERSIONS[dep];
      if (!tested) throw new Error(`${dep} is at * but not in the root package.json`);
      return [dep, tested];
    }),
  );
}

/** The client as it is: its package.json (at the version staged), its README and LICENSE, `dist` and `src`. */
function stageClient(): string {
  const dir = dirOf('client');
  const target = join(OUT, 'client');
  mkdirSync(target, { recursive: true });
  for (const file of ['README.md', 'LICENSE']) cpSync(join(dir, file), join(target, file));
  writeFileSync(join(target, 'package.json'), JSON.stringify(manifests['client'], null, 2) + '\n');
  for (const folder of ['dist', 'src']) {
    cpSync(join(dir, folder), join(target, folder), {
      recursive: true,
      filter: (path) => !path.endsWith('.tsbuildinfo'),
    });
  }
  return target;
}

function stage(name: Name): string {
  if (name === 'client') return stageClient();
  const dir = dirOf(name);
  const target = join(OUT, name);
  const extras = EXTRAS[name] ?? [];
  for (const [from, to] of [...extras, [join(dir, 'dist'), 'dist'], [join(ROOT, 'LICENSE'), 'LICENSE']] as const) {
    mkdirSync(dirname(join(target, to)), { recursive: true });
    cpSync(from, join(target, to), { recursive: true });
  }
  cpSync(join(dir, 'README.md'), join(target, 'README.md'));
  const { private: _p, devDependencies: _d, exports, bin: _b, ...rest } = manifests[name]!;
  // Each entry point, from its source (./src/settings.ts) to what is built from it (./dist/settings.js).
  const built = (source: string) => {
    const file = source.replace(/^\.\/src\//, './dist/').replace(/\.ts$/, '');
    return { types: `${file}.d.ts`, default: `${file}.js` };
  };
  const entries = Object.entries((exports ?? {}) as Record<string, string>).filter(
    ([path]) => path !== '.' && path !== './package.json',
  );
  const manifest =
    name === 'cli'
      ? { ...rest, bin: { unobase: './dist/main.js' } }
      : name === 'admin-backend'
        ? { ...rest, bin: { 'unobase-admin-backend': './dist/main.js' } }
        : {
            ...rest,
            exports: {
              './package.json': './package.json',
              '.': { types: './dist/index.d.ts', default: './dist/index.js' },
              ...Object.fromEntries(entries.map(([path, source]) => [path, built(source)])),
            },
          };
  // The Nx plugin's generators, from their source (./src/generators/init.ts) to what is built (./dist/generators/init.js).
  const generators = name === 'nx' ? ['generators.json'] : [];
  if (name === 'nx') {
    const file = JSON.parse(readFileSync(join(dir, 'generators.json'), 'utf8')) as {
      generators: Record<string, { factory: string }>;
    };
    for (const generator of Object.values(file.generators)) {
      generator.factory = generator.factory.replace(/^\.\/src\//, './dist/').replace(/\.ts$/, '.js');
    }
    writeFileSync(join(target, 'generators.json'), JSON.stringify(file, null, 2) + '\n');
  }
  writeFileSync(
    join(target, 'package.json'),
    JSON.stringify(
      {
        ...manifest,
        keywords: ['unobase', 'postgres', ...(KEYWORDS[name] ?? (name === 'core' ? ['backend'] : ['backend', name]))],
        ...common(name),
        dependencies: dependencies(manifests[name]!.dependencies),
        files: ['dist', ...extras.map(([, to]) => to), ...generators],
      },
      null,
      2,
    ) + '\n',
  );
  return target;
}

rmSync(OUT, { recursive: true, force: true });
buildAdminFrontend();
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
