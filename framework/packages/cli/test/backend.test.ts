import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { backendChoice, backendFiles, frameworkCopies, newBackend, parsePieces, PIECES } from '../src/backend.ts';
import { createStandalone, newProject, VERSION } from '../src/create.ts';
import { CliError, loadProject } from '../src/project.ts';

const temp = mkdtempSync(join(tmpdir(), 'unobase-backend-'));
after(() => rmSync(temp, { recursive: true, force: true }));

test('pieces: all by default, in their order, with what they need', () => {
  assert.deepEqual(parsePieces(undefined), [...PIECES]);
  assert.deepEqual(parsePieces('all'), [...PIECES]);
  assert.deepEqual(parsePieces('none'), []);
  assert.deepEqual(parsePieces('storage, rpc,auth'), ['auth', 'rpc', 'storage']);
  assert.throws(() => parsePieces('rpc,files'), /Unknown piece\(s\): files/);
  assert.throws(() => parsePieces('email'), /The email piece needs the jobs piece/);
  assert.throws(() => parsePieces('openapi'), /The openapi piece needs the rpc piece/);
  assert.deepEqual(parsePieces('jobs,email'), ['jobs', 'email']);
});

test('the framework and the folder are checked', () => {
  assert.deepEqual(backendChoice({}), { framework: 'hono', pieces: [...PIECES], dir: 'backend' });
  assert.throws(() => backendChoice({ framework: 'express' }), /Unknown framework: express. Supported for now: hono/);
  for (const dir of ['Backend', 'my/backend', '../x', 'db', 'api']) {
    assert.throws(() => backendChoice({ dir }), CliError, dir);
  }
});

test('a backend with some pieces: only their packages, imports and settings', () => {
  const p = newProject('shop', 2, 'standalone');
  const files = backendFiles(p, { framework: 'hono', pieces: ['rpc', 'storage'], dir: 'api-server' });
  const pkg = JSON.parse(files['api-server/package.json']!);
  assert.equal(pkg.name, 'shop-api-server');
  assert.deepEqual(Object.keys(pkg.dependencies), ['@unobase/core', '@unobase/rpc', '@unobase/storage', 'hono']);
  assert.equal(pkg.dependencies['@unobase/rpc'], `^${VERSION}`);
  const main = files['api-server/src/main.ts']!;
  assert.match(main, /^import \{ start \} from '@unobase\/core';$/m);
  assert.match(main, /^import \{ rpc \} from '@unobase\/rpc';$/m);
  assert.match(main, /^ {2}pieces: \[rpc\(\), storage\(\)\],$/m);
  assert.doesNotMatch(main, /@unobase\/auth|UB_AUTH_SECRET|UB_SMTP_HOST/);
  assert.match(main, /UB_DB_PORT: '10202'/);
  assert.match(files['api-server/Dockerfile']!, /--workspace shop-api-server/);
  assert.match(files['api-server/Dockerfile']!, /^CMD \["node", "api-server\/src\/main\.ts"\]$/m);
});

test('every piece: the auth and email settings, the jobs hint', () => {
  const main = backendFiles(newProject('shop', 2))['backend/src/main.ts']!;
  assert.match(
    main,
    /pieces: \[auth\(\), rpc\(\), storage\(\), realtime\(\), jobs\(\), email\(\), openapi\(\), admin\(\)\]/,
  );
  assert.match(main, /UB_AUTH_SECRET: 'shop_local_auth_secret_not_for_production'/);
  assert.match(main, /UB_SMTP_PORT: '10206'/);
  assert.match(main, /backend\.jobs\.handle/);
});

test('in the repository: the packages from the workspaces, their sources in the image', () => {
  const files = backendFiles(newProject('shop', 2), { framework: 'hono', pieces: ['rpc', 'openapi'], dir: 'backend' });
  assert.equal(JSON.parse(files['backend/package.json']!).dependencies['@unobase/openapi'], '*');
  assert.deepEqual(JSON.parse(files['backend/project.json']!).implicitDependencies, ['core', 'rpc', 'openapi']);
  const dockerfile = files['backend/Dockerfile']!;
  assert.ok(dockerfile.includes(frameworkCopies(['core', 'rpc', 'openapi'], 'app')));
  assert.match(dockerfile, /^COPY framework\/sql framework\/sql$/m);
  assert.match(dockerfile, /^COPY framework\/spec framework\/spec$/m);
  assert.doesNotMatch(dockerfile, /framework\/auth/);
  assert.doesNotMatch(frameworkCopies(['core', 'rpc'], 'app'), /framework\/spec/);
});

test('unobase new backend in a project: another folder, the workspaces and unobase.json', () => {
  createStandalone(temp, 'my-app');
  const dir = join(temp, 'my-app');
  const project = loadProject(dir);
  assert.throws(() => newBackend(project, backendChoice({}), null), /backend\/ already exists/);

  const created = newBackend(project, backendChoice({ with: 'rpc', dir: 'api-server' }), null);
  assert.equal(created.dir, join(dir, 'api-server'));
  assert.ok(existsSync(join(dir, 'api-server', 'src', 'main.ts')));
  assert.ok(!existsSync(join(dir, 'api-server', 'project.json')), 'no Nx files outside the repository');
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).workspaces, ['backend', 'api-server']);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'unobase.json'), 'utf8')), { backend: 'api-server' });
  assert.equal(loadProject(dir).settings.backend, 'api-server');
  assert.match(readFileSync(join(dir, 'api-server', 'src', 'main.ts'), 'utf8'), /UB_BACKEND_PORT: '10101'/);
});

test('unobase new backend needs the project settings', () => {
  const dir = join(temp, 'bare');
  mkdirSync(join(dir, 'db'), { recursive: true });
  assert.throws(
    () => newBackend({ dir, name: 'bare', env: {}, settings: {} }, backendChoice({}), null),
    /UB_DB_NAME and UB_DB_PORT must be set/,
  );
});
