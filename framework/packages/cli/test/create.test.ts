import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';

import { parse } from 'yaml';

import { createProject, createStandalone, newProject, nextProjectNumber, VERSION } from '../src/create.ts';
import { CliError, parseEnv } from '../src/project.ts';

const REPO = resolve(import.meta.dirname, '../../../..');
let root: string;

/** A copy of what create reads and changes: package.json and the demo's unobase/.env.example. */
before(() => {
  root = mkdtempSync(join(tmpdir(), 'unobase-create-'));
  for (const file of ['package.json', 'projects/demo/unobase/.env.example']) {
    cpSync(join(REPO, file), join(root, file));
  }
});

after(() => rmSync(root, { recursive: true, force: true }));

const read = (path: string) => readFileSync(join(root, path), 'utf8');

test('names are checked', () => {
  assert.deepEqual(newProject('my-shop', 2), {
    name: 'my-shop',
    id: 'my_shop',
    number: 2,
    layout: 'repository',
    packageManager: { name: 'npm' },
  });
  for (const bad of ['Shop', 'x', '1shop', 'my_shop', 'shop-', 'my--shop', 'a'.repeat(33)]) {
    assert.throws(() => newProject(bad, 2), CliError, bad);
  }
});

test('a project: unobase/ with its own db/ only, the next port block, the backend in the npm workspaces', () => {
  assert.equal(nextProjectNumber(join(root, 'projects')), 2);
  const created = createProject(root, 'shop');
  assert.equal(created.project.number, 2);
  assert.deepEqual(created.changed, ['package.json']);

  // The framework's SQL is not copied (it comes with the framework, docs/migrations.md): db/ starts with a hook.
  assert.ok(!existsSync(join(root, 'projects/shop/unobase/db/callbacks')));
  assert.ok(existsSync(join(root, 'projects/shop/unobase/db/migrations/.gitkeep')));
  // The custom endpoints' spec is the backend's: no api/ folder.
  assert.ok(existsSync(join(root, 'projects/shop/backend/openapi.yaml')));
  assert.ok(!existsSync(join(root, 'projects/shop/api')));
  assert.match(
    read('projects/shop/unobase/db/functions/R__1_010_realtime_authorize.sql'),
    /private\.realtime_authorize/,
  );
  const compose = read('projects/shop/unobase/compose.yaml');
  assert.match(compose, /^ {2}migrate-framework:$/m);
  assert.ok(compose.includes('- ../../../framework/packages/core/sql:/framework:ro'));
  assert.match(
    read('projects/shop/backend/Dockerfile'),
    /^COPY framework\/packages\/core\/sql framework\/packages\/core\/sql$/m,
  );
  assert.ok(existsSync(join(root, 'projects/shop/unobase/db/seeds/local/.gitkeep')));
  // The project's folder is no Nx project: its parts are. unobase/ (its SQL and environment), with every command, which
  // the backend depends on (a change to the SQL or the environment affects it); the backend runs dev.
  assert.ok(!existsSync(join(root, 'projects/shop/project.json')));
  assert.ok(!existsSync(join(root, 'projects/shop/unobase/db/project.json')));
  const unobase = JSON.parse(read('projects/shop/unobase/project.json'));
  assert.deepEqual([unobase.name, unobase.tags], ['shop-unobase', ['project:shop', 'type:unobase']]);
  assert.deepEqual(Object.keys(unobase.targets), ['up', 'up-full', 'down', 'migrate', 'db-reset']);
  assert.equal(unobase.implicitDependencies, undefined);
  assert.equal(unobase.targets['up'].options.cwd, 'projects/shop');
  const backendNx = JSON.parse(read('projects/shop/backend/project.json'));
  assert.equal(backendNx.implicitDependencies.at(-1), 'shop-unobase');
  assert.ok(!backendNx.implicitDependencies.some((name: string) => /-(db|infra)$/.test(name)));
  // serve: Node gives the backend the project's settings (it reads only its environment).
  assert.equal(backendNx.targets['serve'].options.command, 'node --env-file=../unobase/.env --watch src/main.ts');
  // The SQL next to compose.yaml; the image has it too.
  assert.ok(compose.includes('- ./db:/db:ro'));
  assert.match(read('projects/shop/backend/Dockerfile'), /^COPY projects\/shop\/unobase\/db db$/m);
  assert.match(read('projects/shop/backend/src/main.ts'), /'\.\.\/\.\.\/unobase\/db'/);
  assert.equal(backendNx.targets['dev'].options.command, 'npx unobase dev');

  const env = parseEnv(read('projects/shop/unobase/.env.example'));
  assert.equal(read('projects/shop/unobase/.env'), read('projects/shop/unobase/.env.example'));
  assert.deepEqual(
    [env['UB_BACKEND_PORT'], env['UB_DB_PORT'], env['UB_SMTP_PORT'], env['UB_APP_URL'], env['UB_CORS_ORIGINS']],
    ['10201', '10202', '10206', 'http://localhost:10200', 'http://localhost:10200'],
  );
  assert.deepEqual([env['UB_DB_NAME'], env['UB_DB_APP_USER']], ['shop', 'shop_app']);
  // Mailpit from this machine: the backend's code no longer says it.
  assert.deepEqual([env['UB_SMTP_HOST'], env['UB_SMTP_SECURITY']], ['localhost', 'none']);
  assert.match(read('projects/shop/unobase/compose.yaml'), /^name: shop$/m);
  assert.match(read('projects/shop/unobase/compose.yaml'), /dockerfile: projects\/shop\/backend\/Dockerfile/);
  assert.doesNotMatch(read('projects/shop/backend/src/main.ts'), /UB_DB_PORT/);
  assert.equal(JSON.parse(read('projects/shop/backend/package.json')).name, 'shop-backend');
  // Nothing to say: no unobase.json.
  assert.ok(!existsSync(join(root, 'projects/shop/unobase/unobase.json')));
  assert.ok(JSON.parse(read('package.json')).workspaces.includes('projects/shop/backend'));

  assert.throws(() => createProject(root, 'shop'), /already exists/);
});

test('the backend in Docker gets every setting of .env, with what differs inside Docker on top', () => {
  const backend = parse(read('projects/shop/unobase/compose.yaml')).services.backend;
  assert.deepEqual(backend.env_file, [{ path: '.env', required: false }]);
  const env = parseEnv(read('projects/shop/unobase/.env.example'));
  // .env has the host's ports (10201, 10202, 10206): inside Docker, the image's port and the services' own.
  assert.equal(env['UB_BACKEND_PORT'], '10201');
  assert.equal(backend.environment.UB_BACKEND_PORT, '8080');
  assert.deepEqual([backend.environment.UB_DB_HOST, backend.environment.UB_DB_PORT], ['postgres', '5432']);
  assert.deepEqual([backend.environment.UB_SMTP_HOST, backend.environment.UB_SMTP_PORT], ['mailpit', '1025']);
  assert.equal(backend.environment.UB_S3_ENDPOINT, 'http://rustfs:9000');
  assert.equal(backend.environment.UB_STORAGE_LOCAL_PATH, '/app/data/storage');
  // Not the owner account: it is for the migrations.
  assert.deepEqual([backend.environment.UB_DB_MIGRATION_USER, backend.environment.UB_DB_MIGRATION_PASSWORD], ['', '']);
  assert.deepEqual(backend.ports, ['${UB_BACKEND_PORT:-10201}:8080']);
});

test('the next project gets the next port block', () => {
  const created = createProject(root, 'my-books');
  assert.equal(created.project.number, 3);
  assert.equal(parseEnv(read('projects/my-books/unobase/.env'))['UB_DB_PORT'], '10302');
  assert.equal(parseEnv(read('projects/my-books/unobase/.env'))['UB_DB_MIGRATION_USER'], 'my_books_owner');
});

test('a standalone project: its own repository, the @unobase packages from npm', () => {
  const parent = join(root, 'elsewhere');
  mkdirSync(parent);
  const created = createStandalone(parent, 'my-app');
  assert.deepEqual([created.project.number, created.project.layout, created.changed], [1, 'standalone', []]);
  const file = (path: string) => readFileSync(join(parent, 'my-app', path), 'utf8');

  // The framework's SQL comes with @unobase/core.
  assert.ok(file('unobase/compose.yaml').includes('- ../node_modules/@unobase/core/sql:/framework:ro'));

  const pkg = JSON.parse(file('package.json'));
  assert.deepEqual(pkg.workspaces, ['backend']);
  assert.equal(pkg.devDependencies['@unobase/cli'], `^${VERSION}`);
  // The versions are the project's root package.json's; the backend lists what it uses at `*`.
  assert.deepEqual(
    [pkg.dependencies['@unobase/core'], pkg.dependencies['@unobase/admin'], pkg.dependencies['better-auth']],
    [`^${VERSION}`, `^${VERSION}`, '^1.7.29'],
  );
  const deps = JSON.parse(file('backend/package.json')).dependencies;
  assert.deepEqual(Object.keys(deps).sort(), Object.keys(pkg.dependencies).sort());
  assert.ok(Object.values(deps).every((range) => range === '*'));
  assert.match(file('unobase/compose.yaml'), /context: \.\.\n\s+dockerfile: backend\/Dockerfile/);
  assert.doesNotMatch(file('backend/Dockerfile'), /framework\//);
  assert.equal(parseEnv(file('unobase/.env'))['UB_BACKEND_PORT'], '10101');
  assert.match(file('.gitignore'), /^\.env$/m);
  assert.ok(!existsSync(join(parent, 'my-app', 'project.json')), 'no Nx files');
  assert.ok(!existsSync(join(parent, 'my-app', 'backend', 'project.json')), 'no Nx files');
  assert.throws(() => createStandalone(parent, 'my-app'), /already exists/);
  // npm's: its lockfile in the image, npx in the README.
  assert.ok(file('backend/Dockerfile').includes('COPY package.json package-lock.json ./\n'));
  assert.ok(file('backend/Dockerfile').includes('RUN npm ci --omit=dev --workspace my-app-backend'));
  assert.ok(!existsSync(join(parent, 'my-app', 'pnpm-workspace.yaml')));
  assert.ok(file('README.md').includes('npm install\nnpx unobase dev'));
});

test('a standalone project with pnpm: pnpm-workspace.yaml, packageManager, pnpm in the image and the README', () => {
  const parent = join(root, 'with-pnpm');
  mkdirSync(parent);
  const created = createStandalone(parent, 'my-app', undefined, { name: 'pnpm', version: '10.15.0' });
  assert.equal(created.project.packageManager.name, 'pnpm');
  const file = (path: string) => readFileSync(join(parent, 'my-app', path), 'utf8');

  const pkg = JSON.parse(file('package.json'));
  assert.equal(pkg.workspaces, undefined, "pnpm's workspaces are in pnpm-workspace.yaml");
  assert.equal(pkg.packageManager, 'pnpm@10.15.0');
  // The versions are in pnpm's catalog, every one the root lists; the root and the backend list them at catalog:.
  const settings = parse(file('pnpm-workspace.yaml'));
  assert.deepEqual(settings.packages, ['backend']);
  assert.equal(settings.catalog['@unobase/core'], `^${VERSION}`);
  assert.equal(settings.catalog['@unobase/cli'], `^${VERSION}`);
  assert.equal(settings.catalog['better-auth'], '^1.7.29');
  assert.deepEqual(
    Object.keys(settings.catalog).sort(),
    Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).sort(),
  );
  for (const range of [...Object.values(pkg.dependencies), ...Object.values(pkg.devDependencies)]) {
    assert.equal(range, 'catalog:');
  }
  assert.ok(
    Object.values(JSON.parse(file('backend/package.json')).dependencies).every((range) => range === 'catalog:'),
  );

  const dockerfile = file('backend/Dockerfile');
  assert.ok(dockerfile.includes('RUN npm install --global pnpm@10.15.0'));
  assert.ok(dockerfile.includes('COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./'));
  assert.ok(dockerfile.includes('RUN pnpm install --frozen-lockfile --prod --filter my-app-backend'));
  assert.ok(dockerfile.includes('COPY --from=deps /app/backend/node_modules backend/node_modules'));
  assert.doesNotMatch(dockerfile, /package-lock|npm ci/);

  const readme = file('README.md');
  assert.ok(readme.includes('pnpm install\npnpm exec unobase dev'), readme);
  assert.doesNotMatch(readme, /npx /);
  assert.match(file('backend/src/main.ts'), /Run: pnpm exec unobase dev/);

  // Its version unknown (created through npx with --package-manager pnpm): the latest tested.
  const unknown = createStandalone(parent, 'other', undefined, { name: 'pnpm' });
  assert.match(
    JSON.parse(readFileSync(join(unknown.dir, 'package.json'), 'utf8')).packageManager,
    /^pnpm@\d+\.\d+\.\d+$/,
  );
});

test('a standalone project with Yarn: workspaces, packageManager, node_modules, Yarn in the image and the README', () => {
  const parent = join(root, 'with-yarn');
  mkdirSync(parent);
  createStandalone(parent, 'my-app', undefined, { name: 'yarn', version: '4.19.0' });
  const file = (path: string) => readFileSync(join(parent, 'my-app', path), 'utf8');

  const pkg = JSON.parse(file('package.json'));
  assert.deepEqual(pkg.workspaces, ['backend'], "Yarn's workspaces are npm's");
  assert.equal(pkg.packageManager, 'yarn@4.19.0');
  assert.ok(!existsSync(join(parent, 'my-app', 'pnpm-workspace.yaml')));
  // node_modules, not Plug'n'Play: Node runs the backend, Compose mounts the framework's SQL from node_modules.
  // The @unobase packages are exempt from Yarn's minimum age; the versions are in its catalog.
  const settings = parse(file('.yarnrc.yml'));
  assert.equal(settings.nodeLinker, 'node-modules');
  assert.deepEqual(settings.npmPreapprovedPackages, ['@unobase/*']);
  assert.equal(settings.catalog['@unobase/core'], `^${VERSION}`);
  assert.equal(pkg.dependencies['@unobase/core'], 'catalog:');
  assert.ok(
    Object.values(JSON.parse(file('backend/package.json')).dependencies).every((range) => range === 'catalog:'),
  );
  assert.match(file('.gitignore'), /^\.yarn\/$/m);

  const dockerfile = file('backend/Dockerfile');
  assert.ok(dockerfile.includes('RUN npm install --global @yarnpkg/cli-dist@4.19.0'));
  assert.ok(dockerfile.includes('COPY package.json yarn.lock .yarnrc.yml ./'));
  assert.ok(dockerfile.includes('RUN yarn workspaces focus my-app-backend --production'));
  assert.ok(dockerfile.includes('COPY --from=deps /app/backend/node_modules backend/node_modules'));
  assert.doesNotMatch(dockerfile, /package-lock|npm ci|pnpm/);

  const readme = file('README.md');
  assert.ok(readme.includes('yarn install\nyarn exec unobase dev'), readme);
  assert.doesNotMatch(readme, /npx |pnpm/);
});
