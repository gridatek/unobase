import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { command, projectPackageManager, unobaseCommand } from '../src/package-manager.ts';

const dir = mkdtempSync(join(tmpdir(), 'unobase-pm-'));
after(() => rmSync(dir, { recursive: true, force: true }));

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
  // In a monorepo: its root's, from a folder inside it (apps/shop).
  project('monorepo', { 'package.json': '{"packageManager":"pnpm@10.15.0"}' });
  mkdirSync(join(dir, 'monorepo', 'apps', 'shop'), { recursive: true });
  assert.deepEqual(projectPackageManager(join(dir, 'monorepo', 'apps', 'shop')), { name: 'pnpm', version: '10.15.0' });
});

test('the commands, as each package manager spells them', () => {
  const pnpm = { name: 'pnpm' } as const;
  const npm = { name: 'npm' } as const;
  assert.equal(command(npm, 'install'), 'npm install');
  assert.equal(command(pnpm, 'install'), 'pnpm install');
  assert.equal(command(pnpm, 'add', ['-D', '@unobase/cli']), 'pnpm add -D @unobase/cli');
  assert.equal(command(npm, 'add', ['-D', '@unobase/cli']), 'npm install -D @unobase/cli');
  assert.equal(unobaseCommand(npm), 'npx unobase');
  // pnpm exec runs its command in the package's folder, not in unobase/ where the commands run: npx keeps the folder.
  assert.equal(unobaseCommand(pnpm), 'npx unobase');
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
