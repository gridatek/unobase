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

test('each unobase.yaml: <project>-unobase, its targets the unobase commands in the project folder', async () => {
  assert.equal(createNodes[0], '**/unobase.{yaml,yml}');
  assert.equal(createNodesV2, createNodes);
  write('apps/shop/unobase/unobase.yaml', 'project: shop\napp-url: https://shop.example.com\n');
  const found = await projects(['apps/shop/unobase/unobase.yaml']);
  const shop = found['apps/shop/unobase'];
  assert.equal(shop.name, 'shop-unobase');
  assert.deepEqual(shop.tags, ['project:shop', 'type:unobase']);
  assert.deepEqual(Object.keys(shop.targets), ['up', 'down', 'migrate', 'db-reset', 'admin', 'config']);
  assert.deepEqual(shop.targets.up.options, { command: 'unobase up', cwd: 'apps/shop' });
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
    'types',
    'api-types-check',
  ]);
  assert.deepEqual(billing.targets.types.options, { command: 'unobase api-types', cwd: 'billing' });
  assert.equal(billing.targets['api-types-check'].options.command, 'unobase api-types --check');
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

test('nx g @unobase/nx:project: registers the plugin, then runs unobase init in the folder (refused when it has one)', async () => {
  const tree = createTreeWithEmptyWorkspace();
  const callback = await projectGenerator(tree, { directory: './packages/shop/', skipFormat: true });
  assert.equal(typeof callback, 'function');
  assert.ok(readNxJson(tree)!.plugins!.includes('@unobase/nx'));
  tree.write('packages/billing/unobase/unobase.yaml', 'project: billing\n');
  await assert.rejects(
    projectGenerator(tree, { directory: 'packages/billing' }),
    /packages\/billing\/unobase already exists/,
  );
  await assert.rejects(projectGenerator(tree, { directory: '../outside' }), /a folder in the workspace/);
});

test('unobaseInit: the unobase command makes the folder and its unobase/', () => {
  // A workspace inside this package: Node finds @unobase/cli from it (this repository's).
  const workspace = mkdtempSync(join(import.meta.dirname, 'tmp-'));
  try {
    writeFileSync(join(workspace, 'package.json'), '{ "name": "ws", "private": true }');
    unobaseInit(workspace, 'packages/shop', { name: 'shop', basePort: '10700' });
    const yaml = readFileSync(join(workspace, 'packages/shop/unobase/unobase.yaml'), 'utf8');
    assert.match(yaml, /^project: shop$/m);
    assert.match(readFileSync(join(workspace, 'packages/shop/unobase/unobase-local.yaml'), 'utf8'), /10701/);
    assert.ok(existsSync(join(workspace, 'packages/shop/unobase/db')));
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
