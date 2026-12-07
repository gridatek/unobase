import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { addPnpmWorkspace } from '../src/backend.ts';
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
  assert.deepEqual(agent('yarn/4.10.3 npm/? node/v26.5.0 linux x64'), { name: 'npm', unsupported: 'yarn' });
  assert.deepEqual(packageManagerOption('pnpm'), { name: 'pnpm' });
  assert.throws(() => packageManagerOption('yarn'), CliError);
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
});

test('the commands, as each package manager spells them', () => {
  const pnpm = { name: 'pnpm' } as const;
  const npm = { name: 'npm' } as const;
  assert.equal(command(npm, 'install'), 'npm install');
  assert.equal(command(pnpm, 'install'), 'pnpm install');
  assert.equal(unobaseCommand(npm), 'npx unobase');
  assert.equal(unobaseCommand(pnpm), 'pnpm exec unobase');
  assert.equal(command(pnpm, 'execute', ['@unobase/admin-backend@1.0.0']), 'pnpm dlx @unobase/admin-backend@1.0.0');
});

test('pnpm-workspace.yaml: the backend added to packages, the rest of the file kept, once', () => {
  const file = join(dir, 'pnpm-workspace.yaml');
  writeFileSync(file, '# mine\npackages:\n  - backend\n\nonlyBuiltDependencies:\n  - esbuild\n');
  assert.equal(addPnpmWorkspace(file, 'api'), true);
  assert.equal(
    readFileSync(file, 'utf8'),
    '# mine\npackages:\n  - backend\n  - api\n\nonlyBuiltDependencies:\n  - esbuild\n',
  );
  assert.equal(addPnpmWorkspace(file, 'api'), false);
  rmSync(file);
  assert.equal(addPnpmWorkspace(file, 'api'), true);
  assert.equal(readFileSync(file, 'utf8'), 'packages:\n  - api\n');
});
