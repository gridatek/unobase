import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';

import { createProject, createStandalone, newProject, nextProjectNumber, VERSION } from '../src/create.ts';
import { CliError, parseEnv } from '../src/project.ts';

const REPO = resolve(import.meta.dirname, '../../..');
let root: string;

/** A copy of what create reads and changes: package.json, pom.xml and the demo's .env.example. */
before(() => {
  root = mkdtempSync(join(tmpdir(), 'unobase-create-'));
  mkdirSync(join(root, 'tools'));
  writeFileSync(join(root, 'tools', 'mvnw.mjs'), '');
  for (const file of ['package.json', 'pom.xml', 'projects/demo/.env.example']) {
    cpSync(join(REPO, file), join(root, file));
  }
});

after(() => rmSync(root, { recursive: true, force: true }));

const read = (path: string) => readFileSync(join(root, path), 'utf8');

test('names, backends and Java packages are checked', () => {
  assert.deepEqual(newProject('my-shop', 2, 'node'), {
    name: 'my-shop',
    id: 'my_shop',
    number: 2,
    backend: 'node',
    javaPackage: 'com.example.myshop',
    layout: 'repository',
  });
  for (const bad of ['Shop', 'x', '1shop', 'my_shop', 'shop-', 'my--shop', 'a'.repeat(33)]) {
    assert.throws(() => newProject(bad, 2, 'node'), CliError, bad);
  }
  assert.throws(() => newProject('shop', 2, 'go' as 'node'), /--backend/);
  assert.throws(() => newProject('shop', 2, 'java', 'Shop'), /--package/);
  assert.throws(() => newProject('shop', 1, 'java', undefined, 'standalone'), /Maven Central/);
});

test('a Node project: its own db/ only, the next port block, the backend in the npm workspaces', () => {
  assert.equal(nextProjectNumber(join(root, 'projects')), 2);
  const created = createProject(root, 'shop', 'node');
  assert.equal(created.project.number, 2);
  assert.deepEqual(created.changed, ['package.json']);

  // The framework's SQL is not copied (it comes with the framework, docs/migrations.md): db/ starts with a hook.
  assert.ok(!existsSync(join(root, 'projects/shop/db/callbacks')));
  assert.ok(existsSync(join(root, 'projects/shop/db/migrations/.gitkeep')));
  assert.match(read('projects/shop/db/functions/R__1_010_realtime_authorize.sql'), /private\.realtime_authorize/);
  const compose = read('projects/shop/compose.yaml');
  assert.match(compose, /^ {2}migrate-framework:$/m);
  assert.ok(compose.includes('- ../../framework/sql:/framework:ro'));
  assert.match(read('projects/shop/backend-node/Dockerfile'), /^COPY framework\/sql framework\/sql$/m);
  assert.ok(existsSync(join(root, 'projects/shop/db/seeds/local/.gitkeep')));

  const env = parseEnv(read('projects/shop/.env.example'));
  assert.equal(read('projects/shop/.env'), read('projects/shop/.env.example'));
  assert.deepEqual(
    [env['UB_BACKEND_PORT'], env['UB_DB_PORT'], env['UB_SMTP_PORT'], env['UB_APP_URL'], env['UB_CORS_ORIGINS']],
    ['10201', '10202', '10206', 'http://localhost:10200', 'http://localhost:10200'],
  );
  assert.deepEqual([env['UB_DB_NAME'], env['UB_DB_APP_USER']], ['shop', 'shop_app']);
  assert.match(read('projects/shop/compose.yaml'), /^name: shop$/m);
  assert.match(read('projects/shop/compose.yaml'), /dockerfile: projects\/shop\/backend-node\/Dockerfile/);
  assert.match(read('projects/shop/backend-node/src/main.ts'), /UB_DB_PORT: '10202'/);
  assert.equal(JSON.parse(read('projects/shop/backend-node/package.json')).name, 'shop-backend-node');
  assert.deepEqual(JSON.parse(read('projects/shop/unobase.json')), { backend: 'node' });
  assert.ok(JSON.parse(read('package.json')).workspaces.includes('projects/shop/backend-node'));

  assert.throws(() => createProject(root, 'shop', 'node'), /already exists/);
});

test('a Java project: the next block again, its module in the root pom', () => {
  const created = createProject(root, 'my-books', 'java');
  assert.equal(created.project.number, 3);
  assert.deepEqual(created.changed, ['pom.xml']);
  const modules = [...read('pom.xml').matchAll(/<module>(.+)<\/module>/g)].map((m) => m[1]);
  assert.equal(modules.at(-1), 'projects/my-books/backend');
  assert.match(
    read('projects/my-books/backend/src/main/java/com/example/mybooks/MyBooksApplication.java'),
    /^package com\.example\.mybooks;[\s\S]*public class MyBooksApplication/,
  );
  const yml = read('projects/my-books/backend/src/main/resources/application.yml');
  assert.match(yml, /\$\{UB_DB_PORT:10302\}\/\$\{UB_DB_NAME:my_books\}/);
  assert.match(read('projects/my-books/backend/pom.xml'), /<artifactId>my-books-backend<\/artifactId>/);
  // The image builds this backend alone, not through the root pom's modules.
  assert.match(read('projects/my-books/backend/Dockerfile'), /mvn -B -q -N install \\\n/);
  assert.equal(parseEnv(read('projects/my-books/.env'))['UB_DB_MIGRATION_USER'], 'my_books_owner');
});

test('a standalone project: its own repository, @unobase/server from npm', () => {
  const parent = join(root, 'elsewhere');
  mkdirSync(parent);
  const created = createStandalone(parent, 'my-app', 'node');
  assert.deepEqual([created.project.number, created.project.layout, created.changed], [1, 'standalone', []]);
  const file = (path: string) => readFileSync(join(parent, 'my-app', path), 'utf8');

  // The framework's SQL comes with @unobase/server.
  assert.ok(file('compose.yaml').includes('- ./node_modules/@unobase/server/sql:/framework:ro'));

  const pkg = JSON.parse(file('package.json'));
  assert.deepEqual(pkg.workspaces, ['backend-node']);
  assert.equal(pkg.devDependencies['@unobase/cli'], `^${VERSION}`);
  assert.equal(JSON.parse(file('backend-node/package.json')).dependencies['@unobase/server'], `^${VERSION}`);
  assert.match(file('compose.yaml'), /context: \.\n\s+dockerfile: backend-node\/Dockerfile/);
  assert.doesNotMatch(file('backend-node/Dockerfile'), /framework\//);
  assert.equal(parseEnv(file('.env'))['UB_BACKEND_PORT'], '10101');
  assert.match(file('.gitignore'), /^\.env$/m);
  assert.ok(!existsSync(join(parent, 'my-app', 'project.json')), 'no Nx files');
  assert.ok(!existsSync(join(parent, 'my-app', 'backend-node', 'project.json')), 'no Nx files');
  assert.throws(() => createStandalone(parent, 'my-app', 'node'), /already exists/);
});
