import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { parse } from 'yaml';

import {
  ADAPTERS,
  backendChoice,
  backendFiles,
  FRAMEWORK_LIBRARIES,
  FRAMEWORK_TYPES,
  LIBRARIES,
  newBackend,
  parsePieces,
  projectVersions,
  PIECES,
} from '../src/backend.ts';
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
  assert.equal(backendChoice({ framework: 'express' }).framework, 'express');
  assert.equal(backendChoice({ framework: 'fastify' }).framework, 'fastify');
  assert.throws(
    () => backendChoice({ framework: 'koa' }),
    /Unknown framework: koa. Supported: hono, express, fastify, nestjs/,
  );
  for (const dir of ['Backend', 'my/backend', '../x', 'db', 'unobase', 'node_modules']) {
    assert.throws(() => backendChoice({ dir }), CliError, dir);
  }
});

test('a backend with some pieces: only their packages, imports and settings', () => {
  const p = newProject('shop', 2, 'standalone');
  const files = backendFiles(p, { framework: 'hono', pieces: ['rpc', 'storage'], dir: 'api-server' });
  const pkg = JSON.parse(files['api-server/package.json']!);
  assert.equal(pkg.name, 'shop-api-server');
  assert.deepEqual(Object.keys(pkg.dependencies), [
    '@unobase/core',
    '@unobase/rpc',
    '@unobase/storage',
    '@unobase/hono',
    // The libraries of these packages, sorted.
    '@hono/node-server',
    'aws4fetch',
    'hono',
    'postgres',
    'yaml',
  ]);
  // At `*`: the versions are the project's root package.json's, the builder's.
  assert.ok(Object.values(pkg.dependencies).every((range) => range === '*'));
  const versions = projectVersions({ framework: 'hono', pieces: ['rpc', 'storage'] });
  assert.equal(versions.dependencies['postgres'], '^4.2.0');
  assert.equal(versions.dependencies['@unobase/rpc'], `^${VERSION}`);
  assert.deepEqual(Object.keys(versions.dependencies), Object.keys(pkg.dependencies));
  const main = files['api-server/src/main.ts']!;
  assert.match(main, /^import \{ createBackend \} from '@unobase\/core';$/m);
  assert.match(main, /^import \{ serve, unobase \} from '@unobase\/hono';$/m);
  assert.match(main, /^app\.use\(unobase\(backend\)\);$/m);
  assert.match(main, /^await serve\(app, backend\);$/m);
  assert.match(main, /^import \{ rpc \} from '@unobase\/rpc';$/m);
  assert.match(main, /^ {2}pieces: \[rpc\(\), storage\(\)\],$/m);
  assert.doesNotMatch(main, /@unobase\/auth/);
  // Its settings come from the environment: main.ts only says where its own files are.
  assert.doesNotMatch(main, /UB_DB_PORT|UB_SERVER_PORT|UB_AUTH_SECRET|UB_EMAIL_SMTP_HOST/);
  assert.match(main, /^ {2}config: resolve\(import\.meta\.dirname, '\.\.\/\.\.\/unobase\/unobase\.yaml'\),$/m);
  // Its own spec, next to its code: main.ts points at it.
  assert.match(files['api-server/openapi.yaml']!, /^paths: \{\}$/m);
  assert.match(main, /^ {4}UB_OPENAPI_FILE: resolve\(import\.meta\.dirname, '\.\.\/openapi\.yaml'\),$/m);
});

test('every piece, the jobs hint', () => {
  const main = backendFiles(newProject('shop', 2))['backend/src/main.ts']!;
  assert.match(
    main,
    /pieces: \[auth\(\), rpc\(\), storage\(\), realtime\(\), jobs\(\), email\(\), openapi\(\), admin\(\)\]/,
  );
  assert.match(main, /backend\.jobs!\.handle/);
});

test('Express and Fastify: their adapter, their packages, their app', () => {
  const p = newProject('shop', 2, 'standalone');
  const express = backendFiles(p, { framework: 'express', pieces: ['auth', 'rpc'], dir: 'backend' });
  const expressPkg = JSON.parse(express['backend/package.json']!);
  assert.deepEqual(Object.keys(expressPkg.dependencies), [
    '@unobase/core',
    '@unobase/auth',
    '@unobase/rpc',
    '@unobase/express',
    '@better-auth/oauth-provider',
    '@better-auth/passkey',
    'better-auth',
    'express',
    'jose',
    'kysely-postgres-js',
    'postgres',
    'yaml',
  ]);
  assert.deepEqual(Object.keys(expressPkg.devDependencies), ['@types/express']);
  const expressMain = express['backend/src/main.ts']!;
  assert.match(expressMain, /^import express from 'express';$/m);
  // The adapter before the body parser: the framework's routes read their own bodies.
  assert.ok(expressMain.indexOf('app.use(unobase(backend));') < expressMain.indexOf('app.use(express.json());'));
  assert.match(expressMain, /requireUser\(req\)\.email/);

  const fastify = backendFiles(p, { framework: 'fastify', pieces: ['rpc'], dir: 'backend' });
  assert.deepEqual(Object.keys(JSON.parse(fastify['backend/package.json']!).dependencies), [
    '@unobase/core',
    '@unobase/rpc',
    '@unobase/fastify',
    'fastify',
    'postgres',
    'yaml',
  ]);
  assert.match(fastify['backend/src/main.ts']!, /^await app\.register\(unobase\(backend\)\);$/m);
  assert.match(fastify['backend/src/main.ts']!, /hello: 'world'/);
});

test('NestJS: the Express adapter, Nest and SWC, a module, its decorators compiled as Node loads them', () => {
  const p = newProject('shop', 2, 'standalone');
  const files = backendFiles(p, { framework: 'nestjs', pieces: ['rpc'], dir: 'backend' });
  const pkg = JSON.parse(files['backend/package.json']!);
  assert.deepEqual(Object.keys(pkg.dependencies), [
    '@unobase/core',
    '@unobase/rpc',
    '@unobase/express',
    '@nestjs/common',
    '@nestjs/core',
    '@nestjs/platform-express',
    '@swc/core',
    'express',
    'postgres',
    'reflect-metadata',
    'rxjs',
    'yaml',
  ]);
  assert.deepEqual(Object.keys(pkg.devDependencies), ['@types/express']);
  const main = files['backend/src/main.ts']!;
  assert.match(main, /^import \{ serve, unobase \} from '@unobase\/express';$/m);
  // The hook first, then the decorated files: imported after it, so that SWC compiles them.
  assert.ok(main.indexOf("import './decorators.ts';") < main.indexOf("await import('./app.module.ts')"));
  assert.match(main, /^app\.use\(unobase\(backend\)\);$/m);
  assert.doesNotMatch(main, /@(Module|Controller)\(/, 'main.ts stays erasable: Node strips its types');
  assert.match(files['backend/src/decorators.ts']!, /registerHooks\(/);
  assert.match(files['backend/src/app.module.ts']!, /^export class AppModule \{\}$/m);
  const tsconfig = files['backend/tsconfig.json']!;
  assert.match(tsconfig, /"experimentalDecorators": true/);
  assert.doesNotMatch(tsconfig, /erasableSyntaxOnly/);
});

test('in the repository: the packages from the workspaces', () => {
  const files = backendFiles(newProject('shop', 2), { framework: 'hono', pieces: ['rpc', 'openapi'], dir: 'backend' });
  const pkg = JSON.parse(files['backend/package.json']!);
  // Every library it uses, at `*`: the root package.json has the one version of each for the whole repository.
  assert.deepEqual(pkg.dependencies, {
    '@unobase/core': '*',
    '@unobase/rpc': '*',
    '@unobase/openapi': '*',
    '@unobase/hono': '*',
    '@hono/node-server': '*',
    hono: '*',
    postgres: '*',
    yaml: '*',
  });
  const nest = backendFiles(newProject('shop', 2), { framework: 'nestjs', pieces: ['rpc'], dir: 'backend' });
  assert.deepEqual(JSON.parse(nest['backend/package.json']!).devDependencies, { '@types/express': '*' });
  assert.deepEqual(JSON.parse(files['backend/project.json']!).implicitDependencies, [
    'core',
    'rpc',
    'openapi',
    'hono',
    'shop-unobase',
  ]);
});

test('unobase new backend in a project: another folder, the workspaces and unobase.yaml', () => {
  createStandalone(temp, 'my-app', undefined, undefined, { inUse: () => [] });
  const dir = join(temp, 'my-app');
  const project = loadProject(dir);
  assert.throws(() => newBackend(project, backendChoice({}), null), /backend\/ already exists/);

  // The builder chose another version of a library: the new backend keeps it.
  const rootFile = join(dir, 'package.json');
  const root = JSON.parse(readFileSync(rootFile, 'utf8'));
  root.dependencies['postgres'] = '^4.3.0';
  writeFileSync(rootFile, JSON.stringify(root, null, 2) + '\n');

  const created = newBackend(project, backendChoice({ framework: 'express', with: 'rpc', dir: 'api-server' }), null);
  assert.equal(created.dir, join(dir, 'api-server'));
  assert.ok(existsSync(join(dir, 'api-server', 'src', 'main.ts')));
  assert.ok(!existsSync(join(dir, 'api-server', 'project.json')), 'no Nx files outside the repository');
  const after = JSON.parse(readFileSync(rootFile, 'utf8'));
  assert.deepEqual(after.workspaces, ['backend', 'api-server']);
  // What the new backend uses and the root didn't have: its versions, at the root.
  assert.equal(after.dependencies['@unobase/express'], `^${VERSION}`);
  assert.equal(after.dependencies['express'], '^5.3.0');
  assert.equal(after.devDependencies['@types/express'], '^5.0.6');
  assert.equal(after.dependencies['postgres'], '^4.3.0');
  assert.equal(JSON.parse(readFileSync(join(dir, 'api-server', 'package.json'), 'utf8')).dependencies['express'], '*');
  assert.match(readFileSync(join(dir, 'unobase', 'unobase.yaml'), 'utf8'), /^project: my-app\nbackend: api-server$/m);
  assert.equal(loadProject(dir).config.backend, 'api-server');
  assert.match(readFileSync(join(dir, 'api-server', 'src', 'main.ts'), 'utf8'), /UB_OPENAPI_FILE/);
});

test('unobase new backend in a pnpm project: pnpm-workspace.yaml gets the workspace and the versions missing', () => {
  createStandalone(temp, 'pnpm-app', undefined, { name: 'pnpm', version: '10.15.0' }, { inUse: () => [] });
  const dir = join(temp, 'pnpm-app');
  const settingsFile = join(dir, 'pnpm-workspace.yaml');
  // The builder chose another version of a library, in the catalog: the new backend keeps it.
  writeFileSync(settingsFile, readFileSync(settingsFile, 'utf8').replace(/postgres: \S+/, 'postgres: ^4.3.0'));

  const created = newBackend(loadProject(dir), backendChoice({ framework: 'express', with: 'rpc', dir: 'api' }), null);
  assert.ok(created.changed.some((file) => file.endsWith('pnpm-workspace.yaml')));
  const settings = parse(readFileSync(settingsFile, 'utf8'));
  assert.deepEqual(settings.packages, ['backend', 'api']);
  assert.equal(settings.catalog['express'], '^5.3.0');
  assert.equal(settings.catalog['@unobase/express'], `^${VERSION}`);
  assert.equal(settings.catalog['postgres'], '^4.3.0');
  const root = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  assert.equal(root.workspaces, undefined);
  assert.equal(root.dependencies['express'], 'catalog:');
  assert.equal(root.devDependencies['@types/express'], 'catalog:');
  assert.equal(JSON.parse(readFileSync(join(dir, 'api', 'package.json'), 'utf8')).dependencies['express'], 'catalog:');
});

test("unobase new backend in a Bun project: package.json's workspaces and catalog get the folder and the versions missing", () => {
  createStandalone(temp, 'bun-app', undefined, { name: 'bun', version: '1.4.5' }, { inUse: () => [] });
  const dir = join(temp, 'bun-app');
  const file = join(dir, 'package.json');
  // The builder chose another version of a library, in the catalog: the new backend keeps it.
  const before = JSON.parse(readFileSync(file, 'utf8'));
  before.workspaces.catalog.postgres = '^4.3.0';
  writeFileSync(file, JSON.stringify(before, null, 2) + '\n');

  const created = newBackend(loadProject(dir), backendChoice({ framework: 'express', with: 'rpc', dir: 'api' }), null);
  assert.ok(created.changed.some((changed) => changed.endsWith('package.json')));
  const root = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(root.workspaces.packages, ['backend', 'api']);
  assert.equal(root.workspaces.catalog['express'], '^5.3.0');
  assert.equal(root.workspaces.catalog['@unobase/express'], `^${VERSION}`);
  assert.equal(root.workspaces.catalog['postgres'], '^4.3.0');
  assert.equal(root.dependencies['express'], 'catalog:');
  assert.equal(root.devDependencies['@types/express'], 'catalog:');
  assert.equal(JSON.parse(readFileSync(join(dir, 'api', 'package.json'), 'utf8')).dependencies['express'], 'catalog:');
});

test('a project needs its unobase.yaml', () => {
  const dir = join(temp, 'bare');
  mkdirSync(join(dir, 'unobase', 'db'), { recursive: true });
  assert.throws(() => loadProject(dir), /unobase.yaml is missing/);
});

test('the libraries the backend lists are the peer dependencies of the packages, at their tested versions', () => {
  for (const name of ['core', ...PIECES, ...new Set(Object.values(ADAPTERS))]) {
    const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', name, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    // No version of a library is the package's: every one is a peer dependency, at least the tested version.
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      assert.match(dependency, /^@unobase\//, `${name} depends on ${dependency}: a peer dependency instead`);
    }
    const expected = Object.fromEntries(Object.entries(LIBRARIES[name] ?? {}).map(([lib, v]) => [lib, `>=${v}`]));
    assert.deepEqual(manifest.peerDependencies ?? {}, expected, name);
  }
});

test('the root package.json has every library at its tested version: the examples list them at *', () => {
  const root = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', '..', '..', 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const listed = { ...root.dependencies, ...root.devDependencies };
  for (const versions of [...Object.values(LIBRARIES), ...Object.values(FRAMEWORK_LIBRARIES)]) {
    for (const [library, version] of Object.entries(versions ?? {})) {
      assert.equal(listed[library], `^${version}`, library);
    }
  }
  for (const types of Object.values(FRAMEWORK_TYPES)) {
    for (const [library, range] of Object.entries(types ?? {})) assert.equal(listed[library], range, library);
  }
});
