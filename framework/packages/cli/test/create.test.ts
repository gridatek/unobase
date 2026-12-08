import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';

import { parse } from 'yaml';

import { createProject, createStandalone, newProject, VERSION } from '../src/create.ts';
import { parseProjectText } from '../src/config.ts';
import { CliError, loadProject } from '../src/project.ts';
import { configReport } from '../src/tasks.ts';

const REPO = resolve(import.meta.dirname, '../../../..');
let root: string;
/** Every port free: the tests don't depend on what runs on this machine. */
const FREE = { inUse: () => [] };

/** A copy of what create reads and changes: package.json and the demo's settings (its ports: unobase-local.yaml). */
before(() => {
  root = mkdtempSync(join(tmpdir(), 'unobase-create-'));
  for (const file of [
    'package.json',
    'projects/demo/unobase/unobase.yaml',
    'projects/demo/unobase/unobase-local.yaml',
  ]) {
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
  const created = createProject(root, 'shop', undefined, FREE);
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
    /protected\.realtime_authorize/,
  );
  // The services are the framework's compose.yaml: the project has none of its own.
  assert.ok(!existsSync(join(root, 'projects/shop/unobase/compose.yaml')));
  // No image: the backend runs on its own (unobase dev), deployment comes later.
  assert.ok(!existsSync(join(root, 'projects/shop/backend/Dockerfile')));
  assert.ok(existsSync(join(root, 'projects/shop/unobase/db/seeds/local/.gitkeep')));
  // The project's folder is no Nx project: its parts are. unobase/ (its SQL and environment), with every command, which
  // the backend depends on (a change to the SQL or the environment affects it); the backend runs dev.
  assert.ok(!existsSync(join(root, 'projects/shop/project.json')));
  assert.ok(!existsSync(join(root, 'projects/shop/unobase/db/project.json')));
  const unobase = JSON.parse(read('projects/shop/unobase/project.json'));
  assert.deepEqual([unobase.name, unobase.tags], ['shop-unobase', ['project:shop', 'type:unobase']]);
  assert.deepEqual(Object.keys(unobase.targets), ['up', 'down', 'migrate', 'db-reset']);
  assert.equal(unobase.implicitDependencies, undefined);
  assert.equal(unobase.targets['up'].options.cwd, 'projects/shop');
  const backendNx = JSON.parse(read('projects/shop/backend/project.json'));
  assert.equal(backendNx.implicitDependencies.at(-1), 'shop-unobase');
  assert.ok(!backendNx.implicitDependencies.some((name: string) => /-(db|infra)$/.test(name)));
  // serve: the backend reads the project's unobase.yaml itself.
  assert.equal(backendNx.targets['serve'].options.command, 'node --watch src/main.ts');
  assert.equal(backendNx.targets['serve'].dependsOn, undefined);
  assert.match(
    read('projects/shop/backend/src/main.ts'),
    /config: resolve\(import\.meta\.dirname, '\.\.\/\.\.\/unobase\/unobase\.yaml'\)/,
  );
  assert.equal(backendNx.targets['dev'].options.command, 'npx unobase dev');

  // Its configuration: the name, its environments; local has its ports, the next free ones, written one by one.
  const config = parseProjectText(read('projects/shop/unobase/unobase.yaml')) as Record<string, unknown>;
  assert.equal(config['project'], 'shop');
  assert.equal(config['ports'], undefined);
  assert.match(
    read('projects/shop/unobase/unobase.yaml'),
    /^# yaml-language-server: \$schema=\.\.\/\.\.\/\.\.\/framework\/packages\/cli\/config\.schema\.json$/m,
  );
  const project = loadProject(join(root, 'projects/shop'));
  assert.ok(!existsSync(join(root, 'projects/shop/unobase/.env')), 'no file written');
  const env = project.env;
  assert.deepEqual(
    [env['UB_SERVER_PORT'], env['UB_DB_PORT'], env['UB_EMAIL_SMTP_PORT'], env['UB_APP_URL'], env['UB_CORS_ORIGINS']],
    ['10201', '10202', '10206', 'http://localhost:10200', 'http://localhost:10200'],
  );
  assert.deepEqual([env['UB_DB_NAME'], env['UB_DB_APP_USER']], ['shop', 'shop_app']);
  // Mailpit from this machine: the backend's code no longer says it.
  assert.deepEqual([env['UB_EMAIL_SMTP_HOST'], env['UB_EMAIL_SMTP_SECURITY']], ['localhost', 'none']);
  assert.doesNotMatch(read('projects/shop/backend/src/main.ts'), /UB_DB_PORT/);
  assert.equal(JSON.parse(read('projects/shop/backend/package.json')).name, 'shop-backend');
  // The backend is backend/: unobase.yaml doesn't say it.
  assert.equal(project.config.backend, undefined);
  // unobase.yaml: the app, every environment's settings; unobase-local.yaml: what differs on this machine. staging and
  // production run with unobase.yaml alone (their seeds folders made), their secrets from the deployment.
  assert.deepEqual(project.config.sources, { local: 'unobase-local.yaml' });
  assert.equal(project.config.settings['app-url'], 'https://shop.example.com');
  assert.match(
    read('projects/shop/unobase/unobase-local.yaml'),
    /^# yaml-language-server: \$schema=\.\.\/\.\.\/\.\.\/framework\/packages\/cli\/environment\.schema\.json$/m,
  );
  for (const env of ['staging', 'production']) {
    assert.ok(existsSync(join(root, `projects/shop/unobase/db/seeds/${env}`)));
  }
  assert.match(
    configReport(project, 'production'),
    /Its deployment provides: UB_ENV=production, PORT \(default 8080\), SHOP_DB_APP_PASSWORD, SHOP_DB_MIGRATION_PASSWORD, SHOP_AUTH_SECRET\./,
  );
  // local: unobase.yaml's, what differs on top.
  assert.match(configReport(project, 'local'), /^  db\.pool-size +10$/m);
  assert.match(configReport(project, 'local'), /^  db\.ssl +disable$/m);
  assert.ok(JSON.parse(read('package.json')).workspaces.includes('projects/shop/backend'));

  assert.throws(() => createProject(root, 'shop', undefined, FREE), /already exists/);
});

test('the next project gets the next port block', () => {
  const created = createProject(root, 'my-books', undefined, FREE);
  assert.equal(created.project.number, 3);
  const env = loadProject(join(root, 'projects/my-books')).env;
  assert.deepEqual([env['UB_DB_PORT'], env['UB_DB_MIGRATION_USER']], ['10302', 'my_books_owner']);
});

test('a standalone project: its own repository, the @unobase packages from npm', () => {
  const parent = join(root, 'elsewhere');
  mkdirSync(parent);
  const created = createStandalone(parent, 'my-app', undefined, undefined, FREE);
  assert.deepEqual([created.project.number, created.project.layout, created.changed], [1, 'standalone', []]);
  const file = (path: string) => readFileSync(join(parent, 'my-app', path), 'utf8');

  assert.ok(!existsSync(join(parent, 'my-app', 'unobase', 'compose.yaml')));
  assert.ok(!existsSync(join(parent, 'my-app', 'backend', 'Dockerfile')));
  assert.ok(!existsSync(join(parent, 'my-app', '.dockerignore')));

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
  assert.match(
    file('unobase/unobase.yaml'),
    /^# yaml-language-server: \$schema=\.\.\/node_modules\/@unobase\/cli\/config\.schema\.json$/m,
  );
  assert.equal(loadProject(join(parent, 'my-app')).env['UB_SERVER_PORT'], '10101');
  assert.doesNotMatch(file('.gitignore'), /\.env/);
  assert.ok(!existsSync(join(parent, 'my-app', 'project.json')), 'no Nx files');
  assert.ok(!existsSync(join(parent, 'my-app', 'backend', 'project.json')), 'no Nx files');
  assert.throws(() => createStandalone(parent, 'my-app', undefined, undefined, FREE), /already exists/);
  // npm's: npx in the README.
  assert.ok(!existsSync(join(parent, 'my-app', 'pnpm-workspace.yaml')));
  assert.ok(file('README.md').includes('npm install\nnpx unobase dev'));
});

test('a standalone project with pnpm: pnpm-workspace.yaml, packageManager, pnpm in the README', () => {
  const parent = join(root, 'with-pnpm');
  mkdirSync(parent);
  const created = createStandalone(parent, 'my-app', undefined, { name: 'pnpm', version: '10.15.0' }, FREE);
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

  const readme = file('README.md');
  assert.ok(readme.includes('pnpm install\npnpm exec unobase dev'), readme);
  assert.doesNotMatch(readme, /npx /);
  assert.match(file('backend/src/main.ts'), /Run: pnpm exec unobase dev/);

  // Its version unknown (created through npx with --package-manager pnpm): the latest tested.
  const unknown = createStandalone(parent, 'other', undefined, { name: 'pnpm' }, FREE);
  assert.match(
    JSON.parse(readFileSync(join(unknown.dir, 'package.json'), 'utf8')).packageManager,
    /^pnpm@\d+\.\d+\.\d+$/,
  );
});

test('a standalone project with Bun: its workspaces and catalog in package.json, packageManager, Bun in the README', () => {
  const parent = join(root, 'with-bun');
  mkdirSync(parent);
  createStandalone(parent, 'my-app', undefined, { name: 'bun', version: '1.4.5' }, FREE);
  const file = (path: string) => readFileSync(join(parent, 'my-app', path), 'utf8');

  const pkg = JSON.parse(file('package.json'));
  assert.equal(pkg.packageManager, 'bun@1.4.5');
  assert.deepEqual(pkg.workspaces.packages, ['backend']);
  // The versions are in Bun's catalog, every one the root lists; the root and the backend list them at catalog:.
  assert.equal(pkg.workspaces.catalog['@unobase/core'], `^${VERSION}`);
  assert.deepEqual(
    Object.keys(pkg.workspaces.catalog).sort(),
    Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).sort(),
  );
  for (const range of [...Object.values(pkg.dependencies), ...Object.values(pkg.devDependencies)]) {
    assert.equal(range, 'catalog:');
  }
  assert.ok(
    Object.values(JSON.parse(file('backend/package.json')).dependencies).every((range) => range === 'catalog:'),
  );
  for (const other of ['pnpm-workspace.yaml', '.yarnrc.yml']) assert.ok(!existsSync(join(parent, 'my-app', other)));
  assert.equal(file('.gitignore'), 'node_modules/\ndist/\n');

  const readme = file('README.md');
  assert.ok(readme.includes('bun install\nbun x unobase dev'), readme);
  assert.doesNotMatch(readme, /npx |pnpm|yarn/);
});

test('a standalone project with Yarn: workspaces, packageManager, node_modules, Yarn in the README', () => {
  const parent = join(root, 'with-yarn');
  mkdirSync(parent);
  createStandalone(parent, 'my-app', undefined, { name: 'yarn', version: '4.19.0' }, FREE);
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

  const readme = file('README.md');
  assert.ok(readme.includes('yarn install\nyarn exec unobase dev'), readme);
  assert.doesNotMatch(readme, /npx |pnpm/);
});
