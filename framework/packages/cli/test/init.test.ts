import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';

import { parseProjectText } from '../src/config.ts';
import { init, newProject } from '../src/init.ts';
import { CliError, loadProject } from '../src/project.ts';
import { configReport } from '../src/tasks.ts';

const REPO = resolve(import.meta.dirname, '../../../..');
let root: string;
/** Every port free: the tests don't depend on what runs on this machine. */
const FREE = { inUse: () => [] };

/** A copy of what init reads in the repository: its marker (framework/packages/core) and the demo's ports. */
before(() => {
  root = mkdtempSync(join(tmpdir(), 'unobase-init-'));
  for (const file of [
    'package.json',
    'framework/packages/core/package.json',
    'projects/demo/unobase/unobase.yaml',
    'projects/demo/unobase/unobase-local.yaml',
  ]) {
    cpSync(join(REPO, file), join(root, file));
  }
});

after(() => rmSync(root, { recursive: true, force: true }));

const read = (path: string) => readFileSync(isAbsolute(path) ? path : join(root, path), 'utf8');

/** A folder in the repository's projects/, as a builder makes it before running init there. */
function projectFolder(name: string): string {
  const dir = join(root, 'projects', name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

test('names are checked', () => {
  assert.deepEqual(newProject('my-shop', 2), { name: 'my-shop', id: 'my_shop', number: 2, layout: 'repository' });
  for (const bad of ['Shop', 'x', '1shop', 'my_shop', 'shop-', 'my--shop', 'a'.repeat(33)]) {
    assert.throws(() => newProject(bad, 2), CliError, bad);
  }
});

test('init in the repository: unobase/ only, with its own db/, the next port block (Nx: @unobase/nx, no project.json)', () => {
  const created = init(projectFolder('shop'), FREE);
  assert.equal(created.project.number, 2);
  assert.equal(created.project.layout, 'repository');
  // unobase/ only: no backend, no frontend, no package.json; the builder's stack is theirs.
  assert.deepEqual(readdirSync(join(root, 'projects/shop')), ['unobase']);
  assert.deepEqual(readdirSync(join(root, 'projects/shop/unobase')).sort(), [
    'db',
    'unobase-local.yaml',
    'unobase.yaml',
  ]);

  // The framework's SQL is not copied (it comes with the framework, docs/database/migrations.md): db/ starts with a hook.
  assert.ok(!existsSync(join(root, 'projects/shop/unobase/db/callbacks')));
  assert.ok(existsSync(join(root, 'projects/shop/unobase/db/migrations/.gitkeep')));
  assert.match(
    read('projects/shop/unobase/db/functions/R__1_010_realtime_authorize.sql'),
    /protected\.realtime_authorize/,
  );
  for (const env of ['shared', 'local', 'staging']) {
    assert.ok(existsSync(join(root, `projects/shop/unobase/db/seeds/${env}/.gitkeep`)));
  }
  // Seeds never run in production: no folder for it.
  assert.ok(!existsSync(join(root, 'projects/shop/unobase/db/seeds/production')));
  // The services are the framework's compose.yaml: the project has none of its own.
  assert.ok(!existsSync(join(root, 'projects/shop/unobase/compose.yaml')));

  // Its configuration: the name; local has its ports, the next free ones, written one by one.
  const config = parseProjectText(read('projects/shop/unobase/unobase.yaml')) as Record<string, unknown>;
  assert.equal(config['project'], 'shop');
  assert.equal(config['backend'], undefined);
  assert.match(
    read('projects/shop/unobase/unobase.yaml'),
    /^# yaml-language-server: \$schema=\.\.\/\.\.\/\.\.\/framework\/packages\/cli\/config\.schema\.json$/m,
  );
  assert.match(
    read('projects/shop/unobase/unobase-local.yaml'),
    /^# yaml-language-server: \$schema=\.\.\/\.\.\/\.\.\/framework\/packages\/cli\/environment\.schema\.json$/m,
  );
  const project = loadProject(join(root, 'projects/shop'));
  const env = project.env;
  assert.deepEqual(
    [env['UB_SERVER_PORT'], env['UB_DB_PORT'], env['UB_EMAIL_SMTP_PORT'], env['UB_APP_URL'], env['UB_CORS_ORIGINS']],
    ['10201', '10202', '10206', 'http://localhost:10200', 'http://localhost:10200'],
  );
  assert.deepEqual([env['UB_DB_NAME'], env['UB_DB_APP_USER']], ['shop', 'shop_app']);
  assert.deepEqual([env['UB_EMAIL_SMTP_HOST'], env['UB_EMAIL_SMTP_SECURITY']], ['localhost', 'none']);
  // unobase.yaml: the app, every environment's settings; unobase-local.yaml: what differs on this machine. staging and
  // production run with unobase.yaml alone, their secrets from the deployment.
  assert.deepEqual(project.config.sources, { local: 'unobase-local.yaml' });
  assert.equal(project.config.settings['app-url'], 'https://shop.example.com');
  assert.match(
    configReport(project, 'production'),
    /Its deployment provides: UB_ENV=production, PORT \(default 8080\), SHOP_DB_APP_PASSWORD, SHOP_DB_MIGRATION_PASSWORD, SHOP_AUTH_SECRET\./,
  );
  assert.match(configReport(project, 'local'), /^  db\.pool-size +10$/m);
  assert.match(configReport(project, 'local'), /^  db\.ssl +disable$/m);
  // The repository's package.json is not changed: there is no backend to add to its workspaces.
  assert.equal(read('package.json'), readFileSync(join(REPO, 'package.json'), 'utf8'));

  assert.throws(
    () => init(join(root, 'projects/shop'), FREE),
    /^Error: This folder is a Unobase project already: unobase\/unobase\.yaml \(one unobase\.yaml per project\)\.$/,
  );
});

test('the next project gets the next port block; --name names it', () => {
  const created = init(projectFolder('books'), { ...FREE, name: 'my-books' });
  assert.equal(created.project.number, 3);
  const env = loadProject(join(root, 'projects/books')).env;
  assert.deepEqual([env['UB_DB_PORT'], env['UB_DB_MIGRATION_USER']], ['10302', 'my_books_owner']);
});

test("init in the builder's repository: its name from package.json, the schemas from node_modules", () => {
  const dir = mkdtempSync(join(tmpdir(), 'unobase-own-'));
  try {
    writeFileSync(join(dir, 'package.json'), '{ "name": "@acme/Invoice_App", "private": true }\n');
    const created = init(dir, FREE);
    assert.deepEqual([created.project.name, created.project.layout], ['invoice-app', 'standalone']);
    assert.equal(created.project.number, 1, 'the first free block');
    // Nothing else of the builder's changes: their package.json, no Nx project.
    assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), '{ "name": "@acme/Invoice_App", "private": true }\n');
    assert.deepEqual(readdirSync(dir).sort(), ['package.json', 'unobase']);
    assert.ok(!existsSync(join(dir, 'unobase', 'project.json')));
    assert.match(
      readFileSync(join(dir, 'unobase', 'unobase.yaml'), 'utf8'),
      /^# yaml-language-server: \$schema=\.\.\/node_modules\/@unobase\/cli\/config\.schema\.json$/m,
    );
    assert.equal(loadProject(dir).config.project, 'invoice-app');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("without package.json: the folder's name; a name that can't be one is refused", () => {
  const parent = mkdtempSync(join(tmpdir(), 'unobase-names-'));
  try {
    const plain = join(parent, 'My Notes');
    mkdirSync(plain);
    assert.equal(init(plain, FREE).project.name, 'my-notes');
    const digits = join(parent, '42');
    mkdirSync(digits);
    assert.throws(() => init(digits, FREE), /--name <name>/);
    assert.equal(init(digits, { ...FREE, name: 'answers' }).project.name, 'answers');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test('in a monorepo (Nx, workspaces): each project its own block, not another unobase/ folder ports', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'unobase-monorepo-'));
  try {
    writeFileSync(join(workspace, 'nx.json'), '{}');
    const folder = (path: string) => {
      mkdirSync(join(workspace, path), { recursive: true });
      return join(workspace, path);
    };
    assert.equal(init(folder('packages/shop'), FREE).project.number, 1);
    assert.equal(init(folder('apps/deep/billing'), FREE).project.number, 2);
    assert.throws(
      () => init(folder('packages/blog'), { ...FREE, basePort: '10100' }),
      /ports 10100-10199: packages\/shop has 1010\d/,
    );
    // Workspaces in package.json are a monorepo too (npm, Yarn, Bun).
    const npmWorkspace = mkdtempSync(join(tmpdir(), 'unobase-workspaces-'));
    try {
      writeFileSync(join(npmWorkspace, 'package.json'), '{ "workspaces": ["packages/*"] }');
      for (const name of ['alpha', 'beta']) mkdirSync(join(npmWorkspace, 'packages', name), { recursive: true });
      init(join(npmWorkspace, 'packages', 'alpha'), FREE);
      assert.equal(init(join(npmWorkspace, 'packages', 'beta'), FREE).project.number, 2);
    } finally {
      rmSync(npmWorkspace, { recursive: true, force: true });
    }
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('init <folder>, as Nx generators take a directory: its last part names the Unobase folder, its parent is the project', () => {
  const repo = mkdtempSync(join(tmpdir(), 'unobase-folder-'));
  try {
    writeFileSync(join(repo, 'nx.json'), '{}'); // a monorepo: each project its own block
    const at = (folder: string) => init(repo, { ...FREE, folder });
    const configFile = (project: string) => loadProject(join(repo, project)).configFile;

    // The default: unobase/ there already (without unobase.yaml) is refused, as any folder there.
    mkdirSync(join(repo, 'unobase'));
    assert.throws(() => init(repo, FREE), /^Error: unobase exists already: choose another folder, or move it away\.$/);
    rmSync(join(repo, 'unobase'), { recursive: true });
    // A name: the folder in the repository itself, as unobase/ is.
    assert.equal(at('database').unobase, join(repo, 'database'));
    assert.equal(configFile('.'), join(repo, 'database', 'unobase.yaml'));
    // A path: the project folder is made when it isn't there, and named after it.
    const shop = at('apps/shop/sql');
    assert.deepEqual([shop.unobase, shop.project.name], [join(repo, 'apps', 'shop', 'sql'), 'shop']);
    assert.equal(configFile('apps/shop'), join(repo, 'apps', 'shop', 'sql', 'unobase.yaml'));
    // Written as people write paths: ./, a trailing slash, Windows' backslashes, absolute.
    assert.equal(at('./apps/blog/db/').unobase, join(repo, 'apps', 'blog', 'db'));
    assert.equal(at('apps\\notes\\data-layer').unobase, join(repo, 'apps', 'notes', 'data-layer'));
    assert.equal(
      at(join(repo, 'services', 'billing', 'unobase')).unobase,
      join(repo, 'services', 'billing', 'unobase'),
    );
    // Each project its own ports, whatever its folder's name.
    assert.equal(
      new Set(
        ['.', 'apps/shop', 'apps/blog', 'apps/notes', 'services/billing'].map(
          (p) => loadProject(join(repo, p)).env['UB_DB_PORT'],
        ),
      ).size,
      5,
    );
    // Without Nx or workspaces too: init skips the ports of the projects in the folder it runs in.
    const plain = mkdtempSync(join(tmpdir(), 'unobase-plain-'));
    try {
      const first = init(plain, { ...FREE, folder: 'apps/one/database' }).project.number;
      assert.notEqual(init(plain, { ...FREE, folder: 'apps/two/database' }).project.number, first);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
    // The editor's schemas from the repository's node_modules, however deep the folder.
    assert.match(
      read(join(repo, 'apps', 'shop', 'sql', 'unobase.yaml')),
      /^# yaml-language-server: \$schema=\.\.\/\.\.\/\.\.\/node_modules\/@unobase\/cli\/config\.schema\.json$/m,
    );

    // Anywhere: what counts is unobase.yaml in a folder of the project folder, not where init runs.
    mkdirSync(join(repo, 'apps', 'web', 'assets'), { recursive: true });
    const api = init(join(repo, 'apps', 'web'), { ...FREE, folder: '../api/database' });
    assert.deepEqual([api.unobase, api.project.name], [join(repo, 'apps', 'api', 'database'), 'api']);

    // Refused: a folder there already (., .. too), a name the commands don't look in for unobase.yaml, a project folder
    // with its unobase.yaml already.
    const exists = (shown: string) =>
      new RegExp(`^Error: ${shown} exists already: choose another folder, or move it away\\.$`);
    for (const [folder, error] of [
      ['..', exists('\\.\\.')],
      ['.', exists('\\.')],
      ['', exists('\\.')],
      [
        '.unobase',
        /^Error: \.unobase: the commands look for unobase\.yaml in the project's folders, not in node_modules or a folder starting with a dot; choose another name\.$/,
      ],
      ['apps/web/node_modules', /not in node_modules/],
      ['apps/web/assets', /^Error: apps\/web\/assets exists already: choose another folder, or move it away\.$/],
      [
        'apps/shop/other',
        /^Error: apps\/shop is a Unobase project already: sql\/unobase\.yaml \(one unobase\.yaml per project\)\.$/,
      ],
      [
        'other',
        /^Error: This folder is a Unobase project already: database\/unobase\.yaml \(one unobase\.yaml per project\)\.$/,
      ],
    ] as const) {
      assert.throws(() => at(folder), error, folder);
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('unobase init <folder> prints each path once: the folder, then its file by name', () => {
  const dir = mkdtempSync(join(tmpdir(), 'unobase-print-'));
  try {
    const main = join(import.meta.dirname, '../src/main.ts');
    const run = (cwd: string, ...args: string[]) =>
      spawnSync(process.execPath, [main, 'init', ...args], { cwd, encoding: 'utf8' });
    const created = run(dir, 'apps/shop/database');
    assert.equal(created.status, 0, created.stderr);
    assert.match(
      created.stdout.split('\n')[0]!,
      /^Created apps\/shop\/database\/ for shop \(ports \d+-\d+, in unobase-local\.yaml\)\.$/,
    );
    assert.match(created.stdout, /^ {2}npx unobase -C apps\/shop up /m);
    const again = run(dir, 'apps/shop/other');
    assert.equal(
      again.stderr.trim(),
      'unobase: apps/shop is a Unobase project already: database/unobase.yaml (one unobase.yaml per project).',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
