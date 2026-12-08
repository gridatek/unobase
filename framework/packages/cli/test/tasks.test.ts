import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { parse } from 'yaml';

import type { Project } from '../src/project.ts';
import { composeCommand, flywayRuns, FRAMEWORK_COMPOSE } from '../src/tasks.ts';

const ENV = {
  UB_DB_PORT: '10302',
  UB_DB_NAME: 'shop',
  UB_DB_MIGRATION_USER: 'shop_owner',
  UB_DB_MIGRATION_PASSWORD: 'owner-secret',
  UB_DB_APP_USER: 'shop_app',
  UB_DB_APP_PASSWORD: 'app-secret',
};

const slash = (path: string) => path.replaceAll('\\', '/');

test('migrate --flyway: the same two runs as the migrate services, at the database from this machine', () => {
  const project: Project = {
    dir: join('/p', 'shop'),
    unobase: join('/p', 'shop', 'unobase'),
    db: join('/p', 'shop', 'unobase', 'db'),
    name: 'shop',
    env: ENV,
    settings: {},
  };
  const [framework, own] = flywayRuns(project, join('/fw', 'sql'));
  const shared = {
    FLYWAY_URL: 'jdbc:postgresql://localhost:10302/shop',
    FLYWAY_USER: 'shop_owner',
    FLYWAY_PASSWORD: 'owner-secret',
    FLYWAY_CREATE_SCHEMAS: 'true',
    FLYWAY_PLACEHOLDERS_APP_USER: 'shop_app',
    FLYWAY_PLACEHOLDERS_APP_PASSWORD: 'app-secret',
    REDGATE_DISABLE_TELEMETRY: 'true',
  };
  const fw = slash(join('/fw', 'sql'));
  const db = slash(join('/p', 'shop', 'unobase', 'db'));
  assert.deepEqual(framework, {
    ...shared,
    FLYWAY_LOCATIONS: `filesystem:${fw}/callbacks,filesystem:${fw}/migrations,filesystem:${fw}/functions`,
    FLYWAY_DEFAULT_SCHEMA: 'ub_flyway',
    FLYWAY_SCHEMAS: 'ub_flyway',
    FLYWAY_TABLE: 'schema_history',
  });
  assert.deepEqual(own, {
    ...shared,
    FLYWAY_LOCATIONS: [
      `filesystem:${fw}/callbacks`,
      ...['migrations', 'functions', 'policies', 'seeds/shared', 'seeds/local'].map((f) => `filesystem:${db}/${f}`),
    ].join(','),
    FLYWAY_DEFAULT_SCHEMA: 'private',
    FLYWAY_SCHEMAS: 'private',
  });
});

test("migrate --flyway: UB_DB_HOST and UB_ENV; the project's own environment needs its seeds folder", () => {
  const dir = mkdtempSync(join(tmpdir(), 'ub-flyway-'));
  try {
    const project = (env: Record<string, string>): Project => ({
      dir,
      unobase: join(dir, 'unobase'),
      db: join(dir, 'unobase', 'db'),
      name: 'p',
      env: { ...ENV, ...env },
      settings: {},
    });
    const [framework, own] = flywayRuns(project({ UB_DB_HOST: 'db.internal', UB_ENV: 'staging' }), '/fw');
    assert.equal(framework!['FLYWAY_URL'], 'jdbc:postgresql://db.internal:10302/shop');
    assert.match(own!['FLYWAY_LOCATIONS']!, /\/db\/seeds\/staging$/);
    assert.throws(() => flywayRuns(project({ UB_ENV: 'qa' }), '/fw'), /UB_ENV=qa: no unobase\/db\/seeds\/qa folder/);
    mkdirSync(join(dir, 'unobase', 'db', 'seeds', 'qa'), { recursive: true });
    assert.match(flywayRuns(project({ UB_ENV: 'qa' }), '/fw')[1]!['FLYWAY_LOCATIONS']!, /\/db\/seeds\/qa$/);
    assert.throws(() => flywayRuns(project({ UB_DB_MIGRATION_USER: '' }), '/fw'), /UB_DB_MIGRATION_USER is not set/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compose: the framework's compose.yaml, the project's on top, its name, settings and folders", () => {
  const dir = mkdtempSync(join(tmpdir(), 'ub-compose-'));
  try {
    const unobase = join(dir, 'unobase');
    mkdirSync(join(unobase, 'db'), { recursive: true });
    const project: Project = { dir, unobase, db: join(unobase, 'db'), name: 'shop', env: ENV, settings: {} };
    const base = composeCommand(project, '/fw/sql');
    // No .env and no compose.yaml of its own: the framework's file only.
    assert.deepEqual(base.args, [
      'compose',
      '--project-name',
      'shop',
      '--project-directory',
      unobase,
      '--file',
      FRAMEWORK_COMPOSE,
    ]);
    // Outside the repository, the image is built from the project.
    assert.deepEqual(base.env, {
      UB_FRAMEWORK_SQL: '/fw/sql',
      UB_DB_DIR: join(unobase, 'db'),
      UB_ENV_FILE: join(unobase, '.env'),
      UB_BUILD_CONTEXT: dir,
      UB_BACKEND_DOCKERFILE: 'backend/Dockerfile',
    });

    writeFileSync(join(unobase, '.env.example'), 'UB_DB_PORT=10302\n');
    writeFileSync(join(unobase, 'compose.yaml'), 'services: {}\n');
    writeFileSync(join(unobase, 'compose.override.yaml'), 'services: {}\n');
    const own = composeCommand(
      { ...project, envFile: join(unobase, '.env.example'), settings: { backend: 'api-server' } },
      '/fw/sql',
    );
    assert.deepEqual(own.args.slice(5), [
      '--env-file',
      join(unobase, '.env.example'),
      '--file',
      FRAMEWORK_COMPOSE,
      '--file',
      join(unobase, 'compose.yaml'),
      '--file',
      join(unobase, 'compose.override.yaml'),
    ]);
    assert.equal(own.env['UB_ENV_FILE'], join(unobase, '.env.example'));
    assert.equal(own.env['UB_BACKEND_DOCKERFILE'], 'api-server/Dockerfile');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compose: in this repository, the backend's image is built from its root", () => {
  const dir = join(import.meta.dirname, '..', '..', '..', '..', 'projects', 'shop');
  const unobase = join(dir, 'unobase');
  const project: Project = { dir, unobase, db: join(unobase, 'db'), name: 'shop', env: ENV, settings: {} };
  const { env } = composeCommand(project, '/fw/sql');
  assert.equal(env['UB_BUILD_CONTEXT'], join(dir, '..', '..'));
  assert.equal(env['UB_BACKEND_DOCKERFILE'], 'projects/shop/backend/Dockerfile');
});

test("the framework's compose.yaml: the backend gets every setting of .env, with what differs inside Docker on top", () => {
  const file = parse(readFileSync(FRAMEWORK_COMPOSE, 'utf8'));
  assert.deepEqual(Object.keys(file.services), [
    'postgres',
    'migrate-framework',
    'migrate',
    'rustfs',
    'mailpit',
    'backend',
  ]);
  const backend = file.services.backend;
  assert.deepEqual(backend.profiles, ['full']);
  assert.deepEqual(backend.env_file, [{ path: '${UB_ENV_FILE:?run it with the unobase command}', required: false }]);
  // .env has the host's ports: inside Docker, the image's port and the services' own.
  assert.equal(backend.environment.UB_BACKEND_PORT, '8080');
  assert.deepEqual([backend.environment.UB_DB_HOST, backend.environment.UB_DB_PORT], ['postgres', '5432']);
  assert.deepEqual([backend.environment.UB_SMTP_HOST, backend.environment.UB_SMTP_PORT], ['mailpit', '1025']);
  assert.equal(backend.environment.UB_S3_ENDPOINT, 'http://rustfs:9000');
  assert.equal(backend.environment.UB_STORAGE_LOCAL_PATH, '/app/data/storage');
  // Not the owner account: it is for the migrations.
  assert.deepEqual([backend.environment.UB_DB_MIGRATION_USER, backend.environment.UB_DB_MIGRATION_PASSWORD], ['', '']);
  assert.deepEqual(backend.ports, ['${UB_BACKEND_PORT}:8080']);
  // Another project's ports, through this machine: a login server (projects/accounts for the shop).
  assert.deepEqual(backend.extra_hosts, ['host.docker.internal:host-gateway']);
});
