import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';

import { readJson, readNxJson, updateNxJson } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';

import { initGenerator } from '../src/generators/init.ts';
import { projectGenerator, unobaseInit } from '../src/generators/project.ts';
import { createNodes, type UnobaseNxOptions } from '../src/index.ts';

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
  write('apps/shop/unobase/unobase.yaml', 'project: shop\napps.web.url: https://shop.example.com\n');
  const found = await projects(['apps/shop/unobase/unobase.yaml']);
  const shop = found['apps/shop/unobase'];
  assert.equal(shop.name, 'shop-unobase');
  assert.deepEqual(shop.tags, ['project:shop', 'type:unobase']);
  assert.deepEqual(Object.keys(shop.targets), ['up', 'down', 'migrate', 'db-reset', 'config', 'backend-config']);
  assert.deepEqual(shop.targets.up.options, { command: 'unobase up', cwd: 'apps/shop/unobase' });
  // The backend reads only the config.yaml it writes: a backend's serve depends on it.
  assert.equal(shop.targets['backend-config'].options.command, 'unobase backend-config');
  assert.equal(shop.targets['db-reset'].options.command, 'unobase db-reset');
  assert.equal(shop.targets.up.continuous, undefined);
  // None cached: each one acts on the database or Docker, or writes a file that the environment changes.
  assert.ok(Object.values(shop.targets).every((target: any) => target.cache === undefined));
  assert.equal(shop.targets.migrate.metadata.technologies[0], 'unobase');
});

test("types and types-check when unobase.yaml has types.out; target names from the options", async () => {
  write(
    'billing/db/unobase.yml',
    'project: billing\ntypes:\n  out: [web/src/types.ts, api/src/types.ts]\n',
  );
  const found = await projects(['billing/db/unobase.yml'], { upTargetName: 'db-up', typesTargetName: 'db-types' });
  const billing = found['billing/db'];
  assert.equal(billing.name, 'billing-unobase');
  assert.deepEqual(Object.keys(billing.targets), [
    'db-up',
    'down',
    'migrate',
    'db-reset',
    'config',
    'backend-config',
    'db-types',
    'types-check',
  ]);
  assert.deepEqual(billing.targets['db-types'].options, { command: 'unobase types', cwd: 'billing/db' });
  assert.equal(billing.targets['types-check'].options.command, 'unobase types --check');
});

test("build: cached by what is in the Unobase folder, with the content.yaml it writes for each environment", async () => {
  const build = async (yaml: string, files: Record<string, string> = {}) => {
    write('apps/mail/unobase/unobase.yaml', `project: mail\n${yaml}`);
    for (const [name, text] of Object.entries(files)) write(`apps/mail/unobase/${name}`, text);
    return (await projects(['apps/mail/unobase/unobase.yaml']))['apps/mail/unobase'].targets.build;
  };
  const web = 'apps:\n  web:\n    type: fullstack\n    config-dir: ../build\n  admin:\n    type: frontend\n    config-dir: ../admin\n';
  const { executor, cache, inputs, outputs, options } = await build(`${web}environments:\n  staging:\n    apps:\n      web:\n        config-dir: ../../../dist/mail\n`, {
    'unobase-local.yaml': 'apps.web.config-dir: ..\n',
    'unobase-test.yaml': 'db:\n  name: test\n',
  });
  assert.deepEqual({ executor, cache, inputs, options }, {
    executor: 'nx:run-commands',
    cache: true,
    inputs: ['{projectRoot}/**/*', '^default'],
    options: { command: 'unobase build', cwd: 'apps/mail/unobase' },
  });
  assert.deepEqual(outputs, ['{workspaceRoot}/apps/mail/build/content.yaml', '{workspaceRoot}/dist/mail/content.yaml', '{workspaceRoot}/apps/mail/content.yaml']);
  // A folder Nx can't know, or none: no target, rather than one that restores nothing.
  assert.equal(await build(web, { 'unobase-local.yaml': 'apps.web.config-dir: ${OUT:..}\n' }), undefined);
  assert.equal(await build(web, { 'unobase-local.yaml': 'apps.web.config-dir: ../../../../elsewhere\n' }), undefined);
  assert.equal(await build('apps:\n  web:\n    type: fullstack\n', { 'unobase-local.yaml': '' }), undefined);
});

test("frontend-config when a frontend has a config-dir: its config.json, in the Unobase folder", async () => {
  write('apps/notes/unobase/unobase.yaml', 'project: notes\napps:\n  api:\n    type: backend\n    config-dir: ../backend\n  web:\n    type: frontend\n    config-dir: ../frontend/public\n');
  const notes = (await projects(['apps/notes/unobase/unobase.yaml']))['apps/notes/unobase'];
  assert.deepEqual(notes.targets['frontend-config'].options, { command: 'unobase frontend-config', cwd: 'apps/notes/unobase' });
  assert.equal(notes.targets['frontend-config'].continuous, undefined);
  // Its name from the options, as the others'.
  const renamed = await projects(['apps/notes/unobase/unobase.yaml'], { frontendConfigTargetName: 'write-config' });
  assert.ok(renamed['apps/notes/unobase'].targets['write-config']);
  // Without config-dir, or with a backend's or a fullstack app's only: no target (unobase frontend-config would refuse).
  write('apps/plain/unobase/unobase.yaml', 'project: plain\napps:\n  api:\n    type: backend\n    config-dir: ../backend\n  web:\n    type: frontend\n    url: https://plain.example.com\n  blog:\n    type: fullstack\n    config-dir: ../build\n');
  const plain = (await projects(['apps/plain/unobase/unobase.yaml']))['apps/plain/unobase'];
  assert.equal(plain.targets['frontend-config'], undefined);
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
  // @unobase/cli isn't installed in it: found from the plugin (this repository's).
  const workspace = mkdtempSync(join(tmpdir(), 'unobase-nx-init-'));
  try {
    writeFileSync(join(workspace, 'package.json'), '{ "name": "ws", "private": true }');
    unobaseInit(workspace, 'packages/shop/unobase', 'packages/shop/unobase', { name: 'shop', basePort: '10700' });
    assert.match(readFileSync(join(workspace, 'packages/shop/unobase/unobase.yaml'), 'utf8'), /^project: shop$/m);
    assert.match(readFileSync(join(workspace, 'packages/shop/unobase/unobase-local.yaml'), 'utf8'), /10700/);
    assert.ok(existsSync(join(workspace, 'packages/shop/unobase/db')));
    // The project named after its folder, the one above.
    unobaseInit(workspace, 'packages/blog/database', 'database', {});
    assert.match(readFileSync(join(workspace, 'packages/blog/database/unobase.yaml'), 'utf8'), /^project: blog$/m);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('nx g @unobase/nx:project without a folder: unobase/', async () => {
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

test('dotted keys give the same target as nested YAML', async () => {
  write('store/db/unobase.yaml', 'project: store\napps.web.type: frontend\napps.web.config-dir: ../pages\n');
  const found = await projects(['store/db/unobase.yaml']);
  assert.equal(found['store/db'].targets['frontend-config'].options.command, 'unobase frontend-config');
});

test('frontend-config also sees inline environments and their own YAML files', async () => {
  write('inline/unobase.yaml', 'project: inline\napps.web:\n  type: frontend\nenvironments:\n  local:\n    apps:\n      web.config-dir: ../public\n');
  write('separate/unobase.yml', 'project: separate\napps:\n  web:\n    type: frontend\n');
  write('separate/unobase-local.yaml', 'apps.web.config-dir:\n');
  write('separate/unobase-staging.yml', 'apps:\n  web:\n    config-dir: ../public\n');
  write('empty/unobase.yaml', 'project: empty\napps:\n  web:\n    type: frontend\n    config-dir:\n');
  const found = await projects(['inline/unobase.yaml', 'separate/unobase.yml', 'empty/unobase.yaml']);
  for (const root of ['inline', 'separate']) {
    assert.deepEqual(found[root].targets['frontend-config'].options, { command: 'unobase frontend-config', cwd: root });
  }
  assert.equal(found.empty.targets['frontend-config'], undefined);
});
