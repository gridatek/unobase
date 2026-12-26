import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';

import { parseProjectText } from '../src/config.ts';
import { init, newProject } from '../src/init.ts';
import { CliError, findProject } from '../src/project.ts';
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

/** A project's Unobase folder in the repository's projects/, as a builder makes it before running init in it. */
function projectFolder(name: string): string {
  const dir = join(root, 'projects', name, 'unobase');
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** `path`, made with its parents: a Unobase folder, as the builder makes it before init. */
function made(path: string): string {
  mkdirSync(path, { recursive: true });
  return path;
}

test('names are checked', () => {
  assert.deepEqual(newProject('my-shop', 2), { name: 'my-shop', id: 'my_shop', number: 2, layout: 'repository' });
  for (const bad of ['Shop', 'x', '1shop', 'my_shop', 'shop-', 'my--shop', 'a'.repeat(33)]) {
    assert.throws(() => newProject(bad, 2), CliError, bad);
  }
});

test('init in the repository: in unobase/, made first, its own db/, the next port block (Nx: @unobase/nx, no project.json)', () => {
  const created = init(projectFolder('shop'), FREE);
  assert.equal(created.project.number, 2);
  assert.equal(created.project.layout, 'repository');
  // unobase/ only: no backend, no frontend, no package.json; the builder's stack is theirs.
  assert.deepEqual(readdirSync(join(root, 'projects/shop')), ['unobase']);
  for (const file of ['unobase.yaml', 'unobase-local.yaml']) {
    const lines = readFileSync(join(root, 'projects/shop/unobase', file), 'utf8').split('\n');
    assert.deepEqual(lines.filter((line) => line.startsWith('# ') && !line.includes('$schema') && line.length > 120), [], file);
  }
  assert.deepEqual(readdirSync(join(root, 'projects/shop/unobase')).sort(), [
    '.gitignore',
    'db',
    'unobase-local.yaml',
    'unobase.yaml',
  ]);

  // The framework's SQL is not copied (it comes with the framework, docs/database/migrations.md), nor are its hooks
  // (ub.realtime_authorize…: the framework calls them when the project writes them): db/ starts empty.
  assert.ok(!existsSync(join(root, 'projects/shop/unobase/db/callbacks')));
  assert.ok(!existsSync(join(root, 'projects/shop/unobase/db/policies')), 'no policies/: policies are in migrations');
  for (const folder of ['migrations', 'functions']) {
    assert.deepEqual(readdirSync(join(root, `projects/shop/unobase/db/${folder}`)), ['.gitkeep'], folder);
  }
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
  assert.deepEqual(config['backend'], { url: 'https://shop.example.com', port: '${PORT:3000}', 'max-body-size-kb': '1024', 'function-timeout-seconds': '30', 'config-dir': '../backend' });
  assert.match(
    read('projects/shop/unobase/unobase.yaml'),
    /^# yaml-language-server: \$schema=\.\.\/\.\.\/\.\.\/framework\/packages\/cli\/config\.schema\.json$/m,
  );
  assert.match(
    read('projects/shop/unobase/unobase-local.yaml'),
    /^# yaml-language-server: \$schema=\.\.\/\.\.\/\.\.\/framework\/packages\/cli\/environment\.schema\.json$/m,
  );
  const project = findProject(join(root, 'projects/shop/unobase'));
  const env = project.env;
  assert.deepEqual(
    [env['backend.port'], env['db.port'], env['email.smtp.port'], env['frontend.url']],
    ['10201', '10202', '10206', 'http://localhost:10200'],
  );
  // The frontend's origin is allowed by itself (frontend.url): no cors-origins written.
  assert.equal(env['cors-origins'], undefined);
  // No limits per address on this machine (its browsers share one); on everywhere else (unobase.yaml), each written.
  assert.equal(env['auth.rate-limit.enabled'], 'false');
  assert.deepEqual(
    ['login', 'signup', 'authorize', 'token', 'userinfo'].map((name) => env[`auth.rate-limit.${name}`]),
    ['10', '5', '30', '20', '60'],
  );
  assert.equal(env['services.mailpit-smtp'], env['email.smtp.port']);
  assert.deepEqual([env['db.name'], env['db.app-user']], ['shop', 'shop_app']);
  assert.deepEqual([env['email.smtp.host'], env['email.smtp.security']], ['localhost', 'none']);
  // unobase.yaml: the app, every environment's settings; unobase-local.yaml: what differs on this machine. staging and
  // production run with unobase.yaml alone, their secrets from the deployment.
  assert.deepEqual(project.config.sources, { local: 'unobase-local.yaml' });
  assert.equal((project.config.settings['frontend'] as { url: string }).url, 'https://shop.example.com');
  assert.throws(() => configReport(project, 'production'), /frontend\.url: https:\/\/shop\.example\.com/);
  const ready: typeof project = JSON.parse(JSON.stringify(project).replaceAll('.example.com', '.shop.test'));
  assert.match(
    configReport(ready, 'production'),
    /Its backend starts with: UB_ENV=production, PORT \(default 3000\), SHOP_DB_APP_PASSWORD, SHOP_AUTH_SECRET\.\nunobase migrate runs with: UB_ENV=production, SHOP_DB_APP_PASSWORD, SHOP_DB_MIGRATION_PASSWORD\./,
  );
  assert.match(configReport(project, 'local'), /^  db\.pool-size +10$/m);
  assert.match(configReport(project, 'local'), /^  db\.ssl +disable$/m);
  // The repository's package.json is not changed: there is no backend to add to its workspaces.
  assert.equal(read('package.json'), readFileSync(join(REPO, 'package.json'), 'utf8'));

  assert.throws(
    () => init(join(root, 'projects/shop/unobase'), FREE),
    /^Error: This folder is a Unobase folder already: unobase\.yaml\.$/,
  );
  assert.throws(
    () => init(made(join(root, 'projects/shop/database')), FREE),
    /^Error: shop is a Unobase project already: unobase\/unobase\.yaml \(one unobase\.yaml per project\)\.$/,
  );
});

test('the next project gets the next port block; --name names it', () => {
  const created = init(projectFolder('books'), { ...FREE, name: 'my-books' });
  assert.equal(created.project.number, 3);
  const env = findProject(join(root, 'projects/books/unobase')).env;
  assert.deepEqual([env['db.port'], env['db.migration-user']], ['10302', 'my_books_owner']);
});

test("init in the builder's repository: its name from package.json, the schemas from node_modules", () => {
  const dir = mkdtempSync(join(tmpdir(), 'unobase-own-'));
  try {
    writeFileSync(join(dir, 'package.json'), '{ "name": "@acme/Invoice_App", "private": true }\n');
    const created = init(made(join(dir, 'unobase')), FREE);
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
    assert.equal(findProject(join(dir, 'unobase')).config.project, 'invoice-app');
    // How unobase migrate runs Flyway: its command line, downloaded, in every environment (docs/database/migrations.md).
    assert.equal(findProject(join(dir, 'unobase')).env['migrate.runner'], 'download');
    assert.match(readFileSync(join(dir, 'unobase', 'unobase.yaml'), 'utf8'), /^migrate:\n  runner: download /m);
    assert.doesNotMatch(readFileSync(join(dir, 'unobase', 'unobase-local.yaml'), 'utf8'), /runner/);
    // email: written, commented (no real server yet: without smtp, emails go to the log), its secrets as ${…}.
    const yaml = readFileSync(join(dir, 'unobase', 'unobase.yaml'), 'utf8');
    for (const line of [
      /^# email:/m,
      /^#   from: /m,
      /^#     host: /m,
      /^#     port: 587/m,
      /^#     username: \$\{INVOICE_APP_SMTP_USERNAME\}/m,
      /^#     password: \$\{INVOICE_APP_SMTP_PASSWORD\}/m,
      /^#     security: starttls/m,
    ]) {
      assert.match(yaml, line);
    }
    // What the commands write on this machine stays out of Git: the uploaded files (data/storage), the
    // types' config.yaml (data/types).
    assert.equal(readFileSync(join(dir, 'unobase', '.gitignore'), 'utf8').split('\n').filter((l) => !l.startsWith('#')).join('').trim(), 'data/');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a mail provider's login in unobase.yaml: on this machine, still Mailpit, which has none", () => {
  const dir = mkdtempSync(join(tmpdir(), 'unobase-smtp-'));
  try {
    const { unobase } = init(made(join(dir, 'unobase')), { ...FREE, name: 'notes' });
    const file = join(unobase, 'unobase.yaml');
    const email = `email:
  from: Notes <no-reply@example.com>
  smtp:
    host: smtp.example.com
    port: 587
    username: \${NOTES_SMTP_USERNAME}
    password: \${NOTES_SMTP_PASSWORD}
    security: starttls
`;
    writeFileSync(file, readFileSync(file, 'utf8') + email);
    const { env } = findProject(unobase); // the variables aren't set here
    assert.equal(env['email.smtp.host'], 'localhost');
    assert.deepEqual([env['email.smtp.username'], env['email.smtp.password']], [undefined, undefined]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("without package.json: the folder's name; a name that can't be one is refused", () => {
  const parent = mkdtempSync(join(tmpdir(), 'unobase-names-'));
  try {
    const plain = made(join(parent, 'My Notes', 'unobase'));
    assert.equal(init(plain, FREE).project.name, 'my-notes');
    const digits = made(join(parent, '42', 'unobase'));
    assert.throws(() => init(digits, FREE), /--name <name>/);
    assert.equal(init(digits, { ...FREE, name: 'answers' }).project.name, 'answers');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test('the new project folder itself, still empty: refused, it would take the folder above as the project', () => {
  const parent = mkdtempSync(join(tmpdir(), 'unobase-new-'));
  try {
    const app = made(join(parent, 'my-app'));
    assert.throws(() => init(app, FREE), (e: Error) => e instanceof CliError && e.message.includes(parent) && /mkdir unobase/.test(e.message));
    assert.deepEqual(readdirSync(app), []);
    assert.equal(init(made(join(app, 'unobase')), FREE).project.name, 'my-app');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("a .gitignore already there keeps its lines; a package.json with a byte order mark is read, a broken one named", () => {
  const dir = mkdtempSync(join(tmpdir(), 'unobase-files-'));
  try {
    const folder = made(join(dir, 'shop', 'unobase'));
    writeFileSync(join(folder, '.gitignore'), 'notes.txt');
    writeFileSync(join(dir, 'shop', 'package.json'), '{ "name": "books", }');
    const main = join(import.meta.dirname, '../src/main.ts');
    const run = () => spawnSync(process.execPath, [main, 'init'], { cwd: folder, encoding: 'utf8' });
    const broken = run();
    assert.equal(broken.status, 1);
    assert.ok(broken.stderr.startsWith(`unobase: ${join(dir, 'shop', 'package.json')} isn't valid JSON: `), broken.stderr);
    assert.deepEqual(readdirSync(folder), ['.gitignore']);

    writeFileSync(join(dir, 'shop', 'package.json'), '\ufeff{ "name": "books" }');
    // Nx reads one with comments.
    writeFileSync(join(dir, 'shop', 'nx.json'), '{\n  // our plugins\n  "plugins": []\n}');
    const created = run();
    assert.equal(created.status, 0, created.stderr);
    assert.match(created.stdout, /^Created .* for books /);
    assert.match(created.stdout, /add @unobase\/nx/);
    assert.match(readFileSync(join(folder, '.gitignore'), 'utf8'), /^notes\.txt\n#.*\ndata\/\n$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('its version; its messages link to the documentation, a file the builder has not', () => {
  const run = (arg: string) => spawnSync(process.execPath, [join(import.meta.dirname, '../src/main.ts'), arg], { encoding: 'utf8' }).stdout;
  const { version } = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8')) as { version: string };
  assert.equal(run('--version').trim(), version);
  assert.match(run('help'), /https:\/\/github\.com\/gridatek\/unobase\/blob\/main\/docs\/get-started\/backend\.md/);
  assert.doesNotMatch(run('help'), /(?<!main\/)docs\//);
});

test('in a monorepo (Nx, workspaces): each project its own block, not another unobase/ folder ports', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'unobase-monorepo-'));
  try {
    writeFileSync(join(workspace, 'nx.json'), '{}');
    const folder = (path: string) => made(join(workspace, path, 'unobase'));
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
      for (const name of ['alpha', 'beta']) made(join(npmWorkspace, 'packages', name, 'unobase'));
      init(join(npmWorkspace, 'packages', 'alpha', 'unobase'), FREE);
      assert.equal(init(join(npmWorkspace, 'packages', 'beta', 'unobase'), FREE).project.number, 2);
    } finally {
      rmSync(npmWorkspace, { recursive: true, force: true });
    }
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('init makes no folder: it writes in the one it runs in, empty, any name; the project is the folder above', () => {
  const repo = mkdtempSync(join(tmpdir(), 'unobase-folder-'));
  try {
    // A repository without Nx or workspaces, @unobase/cli installed at its root: its projects' ports are skipped, and
    // the editor's schemas come from its node_modules, however deep the folder.
    mkdirSync(join(repo, 'node_modules', '@unobase', 'cli'), { recursive: true });
    mkdirSync(join(repo, '.git'));
    const sql = init(made(join(repo, 'apps', 'shop', 'sql')), FREE);
    assert.deepEqual([sql.unobase, sql.project.name], [join(repo, 'apps', 'shop', 'sql'), 'shop']);
    assert.equal(findProject(join(repo, 'apps', 'shop', 'sql')).configFile, join(repo, 'apps', 'shop', 'sql', 'unobase.yaml'));
    assert.deepEqual(readdirSync(join(repo, 'apps', 'shop')), ['sql'], 'no folder of its own');
    assert.match(
      read(join(repo, 'apps', 'shop', 'sql', 'unobase.yaml')),
      /^# yaml-language-server: \$schema=\.\.\/\.\.\/\.\.\/node_modules\/@unobase\/cli\/config\.schema\.json$/m,
    );
    assert.notEqual(init(made(join(repo, 'apps', 'blog', 'unobase')), FREE).project.number, sql.project.number);

    // Hidden files are fine (.gitkeep); anything else is refused, as a name the commands skip and a second Unobase
    // folder in the project.
    const keep = made(join(repo, 'apps', 'notes', 'unobase'));
    writeFileSync(join(keep, '.gitkeep'), '');
    assert.equal(init(keep, FREE).project.name, 'notes');
    const busy = made(join(repo, 'apps', 'web'));
    writeFileSync(join(busy, 'package.json'), '{}');
    assert.throws(
      () => init(busy, FREE),
      /^Error: This folder has files already \(package\.json\): unobase init writes unobase\.yaml, unobase-local\.yaml and db\/ in the folder it runs in\. Make one for them \(mkdir unobase, then cd unobase\) and run it there\.$/,
    );
    assert.throws(() => init(made(join(repo, 'apps', 'web', '.unobase')), FREE), /^Error: \.unobase: unobase\.yaml goes in a folder of the project's, not in node_modules or a folder starting with a dot; make another one\.$/);
    assert.throws(() => init(made(join(repo, 'apps', 'web', 'node_modules')), FREE), /not in node_modules/);
    assert.throws(
      () => init(made(join(repo, 'apps', 'shop', 'other')), FREE),
      /^Error: shop is a Unobase project already: sql\/unobase\.yaml \(one unobase\.yaml per project\)\.$/,
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('unobase init prints what it wrote and what to run there; init <folder> is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'unobase-print-'));
  try {
    const main = join(import.meta.dirname, '../src/main.ts');
    const run = (cwd: string, ...args: string[]) =>
      spawnSync(process.execPath, [main, 'init', ...args], { cwd, encoding: 'utf8' });
    mkdirSync(join(dir, '.git'));
    const created = run(made(join(dir, 'apps', 'shop', 'database')));
    assert.equal(created.status, 0, created.stderr);
    assert.match(
      created.stdout.split('\n')[0]!,
      /^Created unobase\.yaml, unobase-local\.yaml and db\/ for shop \(ports \d+-\d+, in unobase-local\.yaml\)\.$/,
    );
    assert.match(created.stdout, /^ {2}npx unobase up /m);
    // The CLI isn't installed: in the project folder, not in database/ (no package.json above: npm would install there).
    // One command per line: Windows PowerShell 5.1 (Windows' default) refuses &&.
    assert.match(created.stdout, /^ {2}cd \.\.\n {2}npm install -D @unobase\/cli\n {2}cd database$/m);
    assert.ok(!created.stdout.includes('&&'), created.stdout);
    // npx in npm workspaces runs it in the package folder; INIT_CWD is the folder it was typed in, where init writes.
    const typed = made(join(dir, 'apps', 'store', 'unobase'));
    const moved = spawnSync(process.execPath, [main, 'init'], {
      cwd: join(dir, 'apps', 'store'),
      env: { ...process.env, INIT_CWD: typed },
      encoding: 'utf8',
    });
    assert.equal(moved.status, 0, moved.stderr);
    assert.ok(existsSync(join(typed, 'unobase.yaml')));
    // init . is init: the folder it runs in.
    const here = run(made(join(dir, 'apps', 'notes', 'unobase')), '.');
    assert.equal(here.status, 0, here.stderr);
    // A repository's root (.git): the Unobase folder goes in it, made first.
    const repository = made(join(dir, 'fresh-repo'));
    mkdirSync(join(repository, '.git'));
    assert.equal(
      run(repository).stderr.trim(),
      "unobase: This folder is a repository's root (.git): unobase init writes in the project's Unobase folder, made " +
        'first: mkdir unobase, then cd unobase, and run it there.',
    );
    const folder = run(dir, 'apps/blog/unobase');
    assert.equal(
      folder.stderr.trim(),
      'unobase: unobase init makes no folder: make it (mkdir apps/blog/unobase), then run unobase init in it (cd apps/blog/unobase).',
    );
    assert.ok(!existsSync(join(dir, 'apps', 'blog')));
    const again = run(made(join(dir, 'apps', 'shop', 'other')));
    assert.equal(
      again.stderr.trim(),
      'unobase: shop is a Unobase project already: database/unobase.yaml (one unobase.yaml per project).',
    );
    // No flag or command of an older version: unknown, like any other.
    for (const [option, ...args] of [['-C', 'apps/shop', 'up'], ['--flyway', 'migrate']]) {
      const flag = spawnSync(process.execPath, [main, option!, ...args], { cwd: dir, encoding: 'utf8' });
      assert.match(flag.stderr.trim(), new RegExp(`^unobase: Unknown option '${option}'`));
    }
    for (const command of ['create', 'dev', 'api-types', 'db-types']) {
      const old = spawnSync(process.execPath, [main, command], { cwd: dir, encoding: 'utf8' });
      assert.equal(old.stderr.trim(), `unobase: Unknown command: ${command}. Run unobase help.`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('init on Linux arm64 (no Flyway download there, e.g. a dev container on Apple Silicon): Docker on this machine', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ub-init-arm-'));
  try {
    mkdirSync(join(dir, 'unobase'));
    init(join(dir, 'unobase'), { ...FREE, system: { platform: 'linux', arch: 'arm64' } });
    const local = readFileSync(join(dir, 'unobase', 'unobase-local.yaml'), 'utf8');
    assert.match(local, /^migrate:\n  runner: docker /m);
    assert.equal(findProject(join(dir, 'unobase')).env['migrate.runner'], 'docker', 'this machine: docker');
    assert.match(readFileSync(join(dir, 'unobase', 'unobase.yaml'), 'utf8'), /^  runner: download /m, 'deployments: download');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
