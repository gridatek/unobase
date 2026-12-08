import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { parse } from 'yaml';

import { addToBunWorkspaces, addToYaml, updateYaml, usesCatalog, versionSpec } from '../src/catalog.ts';
import {
  command,
  packageManagerOption,
  projectPackageManager,
  runningPackageManager,
  unobaseCommand,
} from '../src/package-manager.ts';
import { CliError } from '../src/project.ts';

const dir = mkdtempSync(join(tmpdir(), 'unobase-pm-'));
after(() => rmSync(dir, { recursive: true, force: true }));

test('the package manager running the command: from the user agent; another one gets npm, and says which', () => {
  const agent = (value?: string) => runningPackageManager(value === undefined ? {} : { npm_config_user_agent: value });
  assert.deepEqual(agent('pnpm/10.15.0 npm/? node/v26.5.0 linux x64'), { name: 'pnpm', version: '10.15.0' });
  assert.deepEqual(agent('npm/11.6.0 node/v26.5.0 win32 x64 workspaces/false'), { name: 'npm' });
  assert.deepEqual(agent(), { name: 'npm' });
  assert.deepEqual(agent('yarn/4.19.0 npm/? node/v26.5.0 linux x64'), { name: 'yarn', version: '4.19.0' });
  assert.deepEqual(agent('yarn/1.22.22 npm/? node/v26.5.0 linux x64'), {
    name: 'npm',
    unsupported: 'Yarn 1.22.22 (Yarn 2 and later are)',
  });
  assert.deepEqual(agent('bun/1.4.5 npm/? node/v26.5.0 linux x64'), { name: 'bun', version: '1.4.5' });
  assert.deepEqual(agent('deno/2.5.0 npm/? node/v26.5.0 linux x64'), { name: 'npm', unsupported: 'deno' });
  assert.deepEqual(packageManagerOption('pnpm'), { name: 'pnpm' });
  assert.deepEqual(packageManagerOption('yarn'), { name: 'yarn' });
  assert.deepEqual(packageManagerOption('bun'), { name: 'bun' });
  assert.throws(() => packageManagerOption('deno'), CliError);
});

test("a project's package manager: packageManager, else its lockfile, else npm", () => {
  const project = (name: string, files: Record<string, string>) => {
    const folder = join(dir, name);
    mkdirSync(folder, { recursive: true });
    for (const [path, content] of Object.entries({ 'package.json': '{}', ...files })) {
      writeFileSync(join(folder, path), content);
    }
    return projectPackageManager(folder);
  };
  assert.deepEqual(project('declared', { 'package.json': '{"packageManager":"pnpm@10.15.0"}' }), {
    name: 'pnpm',
    version: '10.15.0',
  });
  assert.deepEqual(project('locked', { 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n" }), { name: 'pnpm' });
  assert.deepEqual(project('plain', { 'package-lock.json': '{}' }), { name: 'npm' });
  assert.deepEqual(project('yarn', { 'package.json': '{"packageManager":"yarn@4.19.0+sha512.abc"}' }), {
    name: 'yarn',
    version: '4.19.0',
  });
  assert.deepEqual(project('berry', { '.yarnrc.yml': 'nodeLinker: node-modules\n' }), { name: 'yarn' });
  assert.deepEqual(project('classic', { 'package.json': '{"packageManager":"yarn@1.22.22"}' }), { name: 'npm' });
  assert.deepEqual(project('bun', { 'package.json': '{"packageManager":"bun@1.4.5"}' }), {
    name: 'bun',
    version: '1.4.5',
  });
  assert.deepEqual(project('bun-locked', { 'bun.lock': '{}' }), { name: 'bun' });
});

test('the commands, as each package manager spells them', () => {
  const pnpm = { name: 'pnpm' } as const;
  const npm = { name: 'npm' } as const;
  assert.equal(command(npm, 'install'), 'npm install');
  assert.equal(command(pnpm, 'install'), 'pnpm install');
  assert.equal(unobaseCommand(npm), 'npx unobase');
  assert.equal(unobaseCommand(pnpm), 'pnpm exec unobase');
  assert.equal(command(pnpm, 'execute', ['@unobase/admin-backend@1.0.0']), 'pnpm dlx @unobase/admin-backend@1.0.0');
  const yarn = { name: 'yarn' } as const;
  assert.equal(command(yarn, 'install'), 'yarn install');
  assert.equal(unobaseCommand(yarn), 'yarn exec unobase');
  assert.equal(command(yarn, 'execute', ['@unobase/admin-backend@1.0.0']), 'yarn dlx @unobase/admin-backend@1.0.0');
  const bun = { name: 'bun' } as const;
  assert.equal(command(bun, 'install'), 'bun install');
  assert.equal(unobaseCommand(bun), 'bun x unobase');
  assert.equal(command(bun, 'execute', ['@unobase/admin-backend@1.0.0']), 'bun x @unobase/admin-backend@1.0.0');
});

test("Bun's workspaces in package.json: the folders and the catalog, the versions there kept, once", () => {
  const pkg: { workspaces?: string[] | { packages?: string[]; catalog?: Record<string, string> } } = {
    workspaces: ['backend'],
  };
  assert.equal(
    addToBunWorkspaces(pkg, { workspace: 'api', catalog: { hono: '^4.9.0', '@unobase/core': '^1.0.0' } }),
    true,
  );
  assert.deepEqual(pkg.workspaces, {
    packages: ['backend', 'api'],
    catalog: { '@unobase/core': '^1.0.0', hono: '^4.9.0' },
  });
  // A version there is the builder's: kept.
  assert.equal(addToBunWorkspaces(pkg, { workspace: 'api', catalog: { hono: '^5.0.0' } }), false);
  assert.equal(addToBunWorkspaces(pkg, { catalog: { yaml: '^2.9.1' } }), true);
  assert.deepEqual(Object.keys((pkg.workspaces as { catalog: object }).catalog), ['@unobase/core', 'hono', 'yaml']);
  assert.equal(usesCatalog({ name: 'bun' }), true);
  assert.equal(usesCatalog({ name: 'npm' }), false);
  assert.equal(versionSpec({ name: 'bun' }), 'catalog:');
});

test('the catalog file: a workspace and the versions missing added, the rest of the file kept, once', () => {
  const mine =
    '# mine\npackages:\n  - backend\ncatalog:\n  hono: ^4.0.0 # pinned\nonlyBuiltDependencies:\n  - esbuild\n';
  const added = addToYaml(mine, { workspace: 'api', catalog: { hono: '^4.9.0', '@unobase/core': '^1.0.0' } });
  assert.equal(added.changed, true);
  assert.deepEqual(parse(added.text), {
    packages: ['backend', 'api'],
    // A version there is the builder's: kept. The others are added, sorted.
    catalog: { '@unobase/core': '^1.0.0', hono: '^4.0.0' },
    onlyBuiltDependencies: ['esbuild'],
  });
  assert.match(added.text, /^# mine$/m);
  assert.match(added.text, /hono: \^4\.0\.0 # pinned/);
  assert.equal(addToYaml(added.text, { workspace: 'api', catalog: { hono: '^5.0.0' } }).changed, false);

  // A new file (Yarn: no packages).
  assert.deepEqual(parse(addToYaml('', { catalog: { yaml: '^2.9.1' } }).text), { catalog: { yaml: '^2.9.1' } });

  const file = 'pnpm-workspace.yaml';
  writeFileSync(join(dir, file), mine);
  assert.equal(updateYaml(dir, file, { workspace: 'api' }), true);
  assert.deepEqual(parse(readFileSync(join(dir, file), 'utf8')).packages, ['backend', 'api']);
  assert.equal(updateYaml(dir, file, { workspace: 'api' }), false);
  assert.equal(versionSpec({ name: 'npm' }), '*');
  assert.equal(versionSpec({ name: 'pnpm' }), 'catalog:');
});
