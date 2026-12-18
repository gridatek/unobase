import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';

import { readJson, readNxJson, updateNxJson } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';

import { initGenerator } from '../src/generators/init.ts';
import { projectGenerator, unobaseInit } from '../src/generators/project.ts';
import { createNodes, createNodesV2, type UnobaseNxOptions } from '../src/index.ts';

const root = mkdtempSync(join(tmpdir(), 'unobase-nx-'));
after(() => rmSync(root, { recursive: true, force: true }));

function write(path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** The projects Nx gets from these unobase.yaml files. */
async function projects(files: string[], options?: UnobaseNxOptions) {
  const results = await createNodes[1](files, options, { workspaceRoot: root, nxJsonConfiguration: {} });
  return Object.assign({}, ...results.map(([, result]) => result.projects));
}

test('each unobase.yaml: <project>-unobase, its targets the unobase commands in its folder', async () => {
  assert.equal(createNodes[0], '**/unobase.{yaml,yml}');
  assert.equal(createNodesV2, createNodes);
  write('apps/shop/unobase/unobase.yaml', 'project: shop\nfrontend.url: https://shop.example.com\n');
  const found = await projects(['apps/shop/unobase/unobase.yaml']);
  const shop = found['apps/shop/unobase'];
  assert.equal(shop.name, 'shop-unobase');
  assert.deepEqual(shop.tags, ['project:shop', 'type:unobase']);
  assert.deepEqual(Object.keys(shop.targets), ['up', 'down', 'migrate', 'db-reset', 'admin', 'config', 'backend-config']);
  assert.deepEqual(shop.targets.up.options, { command: 'unobase up', cwd: 'apps/shop/unobase' });
  // The backend reads only the config.yaml it writes: a backend's serve depends on it.
  assert.equal(shop.targets['backend-config'].options.command, 'unobase backend-config');
  assert.equal(shop.targets['db-reset'].options.command, 'unobase db-reset');
  // The admin keeps running; the others end.
  assert.equal(shop.targets.admin.continuous, true);
  assert.equal(shop.targets.up.continuous, undefined);
  // Nothing cached: each one acts on the database or Docker.
  assert.ok(Object.values(shop.targets).every((target: any) => target.cache === undefined));
  assert.equal(shop.targets.migrate.metadata.technologies[0], 'unobase');
});

test("api-types and api-types-check when unobase.yaml has api-types' file and names; target names from the options", async () => {
  write(
    'billing/db/unobase.yml',
    'project: billing\napi-types:\n  out: web/src/api-types.ts\n  name: BillingFunctions\n',
  );
  const found = await projects(['billing/db/unobase.yml'], { upTargetName: 'db-up', apiTypesTargetName: 'types' });
  const billing = found['billing/db'];
  assert.equal(billing.name, 'billing-unobase');
  assert.deepEqual(Object.keys(billing.targets), [
    'db-up',
    'down',
    'migrate',
    'db-reset',
    'admin',
    'config',
    'backend-config',
    'types',
    'api-types-check',
  ]);
  assert.deepEqual(billing.targets.types.options, { command: 'unobase api-types', cwd: 'billing/db' });
  assert.equal(billing.targets['api-types-check'].options.command, 'unobase api-types --check');
});

test("db-types and db-types-check when unobase.yaml has db-types.out: the backend's types", async () => {
  write('apps/orders/unobase/unobase.yaml', 'project: orders\ndb-types:\n  out: ../backend/src/db-types.ts\n');
  const orders = (await projects(['apps/orders/unobase/unobase.yaml']))['apps/orders/unobase'];
  assert.deepEqual(orders.targets['db-types'].options, { command: 'unobase db-types', cwd: 'apps/orders/unobase' });
  assert.equal(orders.targets['db-types-check'].options.command, 'unobase db-types --check');
});

test("frontend-config when unobase.yaml has frontend.config-dir: the frontend's config.json, in the Unobase folder", async () => {
  write('apps/notes/unobase/unobase.yaml', 'project: notes\nfrontend:\n  url: https://notes.example.com\n  config-dir: ../frontend/public\n');
  const notes = (await projects(['apps/notes/unobase/unobase.yaml']))['apps/notes/unobase'];
  assert.deepEqual(notes.targets['frontend-config'].options, { command: 'unobase frontend-config', cwd: 'apps/notes/unobase' });
  assert.equal(notes.targets['frontend-config'].continuous, undefined);
  // Its name from the options, as the others'.
  const renamed = await projects(['apps/notes/unobase/unobase.yaml'], { frontendConfigTargetName: 'write-config' });
  assert.ok(renamed['apps/notes/unobase'].targets['write-config']);
  // Without config-dir: no target (unobase frontend-config would refuse).
  write('apps/plain/unobase/unobase.yaml', 'project: plain\nfrontend:\n  url: https://plain.example.com\n');
  const plain = (await projects(['apps/plain/unobase/unobase.yaml']))['apps/plain/unobase'];
  assert.equal(plain.targets['frontend-config'], undefined);
});

test("admin-backend-config when unobase.yaml has admin-backend.config-dir: the admin backend's config.yaml", async () => {
  write('apps/crm/unobase/unobase.yaml', 'project: crm\nadmin-backend:\n  url: https://admin.crm.example.com\n  config-dir: ../admin-backend\n');
  const crm = (await projects(['apps/crm/unobase/unobase.yaml']))['apps/crm/unobase'];
  assert.deepEqual(crm.targets['admin-backend-config'].options, { command: 'unobase backend-config --admin', cwd: 'apps/crm/unobase' });
  const renamed = await projects(['apps/crm/unobase/unobase.yaml'], { adminBackendConfigTargetName: 'admin-config' });
  assert.ok(renamed['apps/crm/unobase'].targets['admin-config']);
  // Without config-dir (the admin in the backend, or unobase admin's): no target.
  write('apps/blog/unobase/unobase.yaml', 'project: blog\nadmin-backend:\n  url: https://admin.blog.example.com\n');
  assert.equal((await projects(['apps/blog/unobase/unobase.yaml']))['apps/blog/unobase'].targets['admin-backend-config'], undefined);
});

test("admin-frontend-config when unobase.yaml has admin-frontend.config-dir: the admin page's config.json", async () => {
  write('apps/desk/unobase/unobase.yaml', 'project: desk\nadmin-frontend:\n  config-dir: ../admin-page\n');
  const desk = (await projects(['apps/desk/unobase/unobase.yaml']))['apps/desk/unobase'];
  assert.deepEqual(desk.targets['admin-frontend-config'].options, {
    command: 'unobase frontend-config --admin',
    cwd: 'apps/desk/unobase',
  });
  const renamed = await projects(['apps/desk/unobase/unobase.yaml'], { adminFrontendConfigTargetName: 'admin-page' });
  assert.ok(renamed['apps/desk/unobase'].targets['admin-page']);
});

test('nx add runs init: the plugin registered in nx.json, once', async () => {
  const tree = createTreeWithEmptyWorkspace();
  await initGenerator(tree, { skipFormat: true });
  await initGenerator(tree, { skipFormat: true });
  assert.deepEqual(
    readNxJson(tree)!.plugins!.filter((p) => p === '@unobase/nx'),
    ['@unobase/nx'],
  );
  // Registered with options already: left as it is.
  const configured = createTreeWithEmptyWorkspace();
  const nxJson = readNxJson(configured)!;
  updateNxJson(configured, { ...nxJson, plugins: [{ plugin: '@unobase/nx', options: { upTargetName: 'db-up' } }] });
  await initGenerator(configured, { skipFormat: true });
  assert.deepEqual(readNxJson(configured)!.plugins, [{ plugin: '@unobase/nx', options: { upTargetName: 'db-up' } }]);
});

test("init adds @unobase/cli at the plugin's version when the workspace doesn't have it", async () => {
  const version = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')).version;
  const tree = createTreeWithEmptyWorkspace();
  await initGenerator(tree, { skipFormat: true });
  assert.equal(readJson(tree, 'package.json').devDependencies['@unobase/cli'], `^${version}`);
  // Already there: its version kept.
  const pinned = createTreeWithEmptyWorkspace();
  pinned.write('package.json', JSON.stringify({ name: 'ws', devDependencies: { '@unobase/cli': '0.5.0' } }));
  await initGenerator(pinned, { skipFormat: true });
  assert.equal(readJson(pinned, 'package.json').devDependencies['@unobase/cli'], '0.5.0');
});

test('nx g @unobase/nx:project <folder>: its last part the Unobase folder, its parent the project', async () => {
  const tree = createTreeWithEmptyWorkspace();
  const callback = await projectGenerator(tree, { directory: './apps/shop/database/', skipFormat: true });
  assert.equal(typeof callback, 'function');
  assert.ok(readNxJson(tree)!.plugins!.includes('@unobase/nx'));
  // A project has one Unobase folder, the folder with unobase.yaml, whatever its name.
  tree.write('packages/billing/sql/unobase.yaml', 'project: billing\n');
  for (const directory of ['packages/billing/unobase', 'packages/billing/database']) {
    await assert.rejects(
      projectGenerator(tree, { directory }),
      /^Error: packages\/billing is a Unobase project already: sql\/unobase\.yaml \(one unobase\.yaml per project\)\.$/,
      directory,
    );
  }
  tree.write('apps/web/assets/logo.svg', '<svg/>');
  for (const [directory, error] of [
    ['../outside', /^Error: \.\.\/outside is outside the workspace: Nx writes its files in it\.$/],
    ['.', /^Error: \. exists already: choose another folder, or move it away\.$/],
    ['', /^Error: \. exists already: choose another folder, or move it away\.$/],
    ['apps/web/assets', /^Error: apps\/web\/assets exists already: choose another folder, or move it away\.$/],
    [
      'apps/web/.database',
      /^Error: \.database: the commands look for unobase\.yaml in the project's folders, not in node_modules or a folder starting with a dot; choose another name\.$/,
    ],
    ['apps/web/node_modules', /not in node_modules/],
  ] as const) {
    await assert.rejects(projectGenerator(tree, { directory }), error, directory);
  }
});

test('unobaseInit: the folder made, then unobase init in it', () => {
  // A workspace inside this package: Node finds @unobase/cli from it (this repository's).
  const workspace = mkdtempSync(join(import.meta.dirname, 'tmp-'));
  try {
    writeFileSync(join(workspace, 'package.json'), '{ "name": "ws", "private": true }');
    unobaseInit(workspace, 'packages/shop/unobase', 'packages/shop/unobase', { name: 'shop', basePort: '10700' });
    assert.match(readFileSync(join(workspace, 'packages/shop/unobase/unobase.yaml'), 'utf8'), /^project: shop$/m);
    assert.match(readFileSync(join(workspace, 'packages/shop/unobase/unobase-local.yaml'), 'utf8'), /10701/);
    assert.ok(existsSync(join(workspace, 'packages/shop/unobase/db')));
    // The project named after its folder, the one above.
    unobaseInit(workspace, 'packages/blog/database', 'database', {});
    assert.match(readFileSync(join(workspace, 'packages/blog/database/unobase.yaml'), 'utf8'), /^project: blog$/m);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('nx g @unobase/nx:project without a folder: unobase/; no prompt, nothing required', async () => {
  const schema = JSON.parse(readFileSync(join(import.meta.dirname, '../generators/project.schema.json'), 'utf8')) as {
    required?: string[];
    properties: { directory: Record<string, unknown> };
  };
  assert.ok(!schema.required?.includes('directory'));
  assert.ok(!('x-prompt' in schema.properties.directory));
  const tree = createTreeWithEmptyWorkspace();
  tree.write('unobase/notes.md', 'mine');
  await assert.rejects(
    projectGenerator(tree, {}),
    /^Error: unobase exists already: choose another folder, or move it away\.$/,
  );
  tree.delete('unobase');
  await projectGenerator(tree, { skipFormat: true });
  // The workspace's root is the project then: refused once it has its Unobase folder.
  tree.write('unobase/unobase.yaml', 'project: ws\n');
  await assert.rejects(
    projectGenerator(tree, {}),
    /^Error: This folder is a Unobase project already: unobase\/unobase\.yaml \(one unobase\.yaml per project\)\.$/,
  );
});

test("nx g @unobase/nx:project reads the path as Nx's own generators: from the folder it runs in, unless it starts with it", async () => {
  const tree = createTreeWithEmptyWorkspace();
  tree.write('apps/shop/database/unobase.yaml', 'project: shop\n');
  tree.write('apps/web/assets/logo.svg', '<svg/>');
  /** The generator run in `folder`: Nx's generators read it from INIT_CWD (npm, npx), else the process's. */
  const from = async (folder: string, directory?: string) => {
    const saved = process.env['INIT_CWD'];
    process.env['INIT_CWD'] = join(tree.root, folder);
    try {
      return await projectGenerator(tree, { ...(directory === undefined ? {} : { directory }), skipFormat: true });
    } finally {
      if (saved === undefined) delete process.env['INIT_CWD'];
      else process.env['INIT_CWD'] = saved;
    }
  };
  const already = (label: string) =>
    new RegExp(
      `^Error: ${label} is a Unobase project already: database/unobase\\.yaml \\(one unobase\\.yaml per project\\)\\.$`,
    );
  // In apps/shop, no folder: unobase/ in this folder, a project already.
  await assert.rejects(from('apps/shop'), already('This folder'));
  // In apps/: shop/other is apps/shop/other; the paths shown from apps/.
  await assert.rejects(from('apps', 'shop/other'), already('shop'));
  await assert.rejects(
    from('apps', 'web/assets'),
    /^Error: web\/assets exists already: choose another folder, or move it away\.$/,
  );
  await assert.rejects(
    from('apps', '../../x'),
    /^Error: \.\.\/\.\.\/x is outside the workspace: Nx writes its files in it\.$/,
  );
  // As @nx/devkit's determineProjectNameAndRootOptions (@nx/js:library…): a path starting with the folder it runs in is
  // from the root. apps/shop/other typed in apps/ is apps/shop/other, not apps/apps/shop/other.
  await assert.rejects(from('apps', 'apps/shop/other'), already('shop'));
  await assert.rejects(
    from('apps/shop', 'apps/shop'),
    /^Error: \. exists already: choose another folder, or move it away\.$/,
  );
  // Only a whole folder name: apps-old/x in apps/ is apps/apps-old/x.
  assert.equal(typeof (await from('apps', 'apps-old/unobase')), 'function');
  assert.ok(!tree.exists('apps-old'));
});

test("the example projects run their Unobase project's config targets the same way: <project>-unobase:<target>", () => {
  const projects = join(import.meta.dirname, '../../../../projects');
  for (const p of ['demo', 'shop', 'helpdesk', 'partner', 'accounts']) {
    for (const [app, target, names] of [
      ['frontend', 'frontend-config', ['serve', 'build']],
      ['backend', 'backend-config', ['serve', 'dev']],
    ] as const) {
      const file = join(projects, p, app, 'project.json');
      const { targets } = JSON.parse(readFileSync(file, 'utf8')) as { targets: Record<string, { dependsOn?: unknown[] }> };
      for (const name of names) {
        const dependsOn = targets[name]?.dependsOn ?? [];
        assert.ok(dependsOn.includes(`${p}-unobase:${target}`), `${p}/${app} ${name}: ${JSON.stringify(dependsOn)}`);
      }
    }
  }  // The partner's admin backend, a backend of its own (option 3): its config.yaml first, as the backend's.
  const { targets } = JSON.parse(readFileSync(join(projects, 'partner', 'admin-backend', 'project.json'), 'utf8')) as {
    targets: Record<string, { dependsOn?: unknown[] }>;
  };
  for (const name of ['serve', 'dev']) {
    assert.ok(targets[name]?.dependsOn?.includes('partner-unobase:admin-backend-config'), `partner/admin-backend ${name}`);
  }
});
