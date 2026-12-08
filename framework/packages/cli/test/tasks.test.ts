import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { parse } from 'yaml';

import { parse as parseToml } from 'smol-toml';

import { checkConfig, type Config } from '../src/config.ts';
import type { Project } from '../src/project.ts';
import { composeCommand, environmentOutput, flywayRuns, FRAMEWORK_COMPOSE } from '../src/tasks.ts';

const ENV = {
  UB_DB_PORT: '10302',
  UB_DB_NAME: 'shop',
  UB_DB_MIGRATION_USER: 'shop_owner',
  UB_DB_MIGRATION_PASSWORD: 'owner-secret',
  UB_DB_APP_USER: 'shop_app',
  UB_DB_APP_PASSWORD: 'app-secret',
};

const CONFIG: Config = { project: 'shop', ports: 10300, settings: {}, environments: {} };

const slash = (path: string) => path.replaceAll('\\', '/');

test('migrate --flyway: the same two runs as the migrate services, at the database from this machine', () => {
  const project: Project = {
    dir: join('/p', 'shop'),
    unobase: join('/p', 'shop', 'unobase'),
    db: join('/p', 'shop', 'unobase', 'db'),
    name: 'shop',
    config: CONFIG,
    env: ENV,
    envFile: join('/p', 'shop', 'unobase', '.env'),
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
      config: CONFIG,
      env: { ...ENV, ...env },
      envFile: join(dir, 'unobase', '.env'),
    });
    const [framework, own] = flywayRuns(project({ UB_DB_HOST: 'db.internal', UB_ENV: 'staging' }), '/fw');
    assert.equal(framework!['FLYWAY_URL'], 'jdbc:postgresql://db.internal:10302/shop');
    assert.match(own!['FLYWAY_LOCATIONS']!, /\/db\/seeds\/staging$/);
    assert.throws(() => flywayRuns(project({ UB_ENV: 'qa' }), '/fw'), /UB_ENV=qa: no unobase\/db\/seeds\/qa folder/);
    mkdirSync(join(dir, 'unobase', 'db', 'seeds', 'qa'), { recursive: true });
    assert.match(flywayRuns(project({ UB_ENV: 'qa' }), '/fw')[1]!['FLYWAY_LOCATIONS']!, /\/db\/seeds\/qa$/);
    assert.throws(() => flywayRuns(project({ UB_DB_MIGRATION_USER: '' }), '/fw'), /UB_DB_MIGRATION_USER is empty/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compose: the framework's compose.yaml, the project's on top, its name, settings and folders", () => {
  const dir = mkdtempSync(join(tmpdir(), 'ub-compose-'));
  try {
    const unobase = join(dir, 'unobase');
    mkdirSync(join(unobase, 'db'), { recursive: true });
    const envFile = join(unobase, '.env');
    const project: Project = { dir, unobase, db: join(unobase, 'db'), name: 'shop', config: CONFIG, env: ENV, envFile };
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
    // Where the SQL is: the framework's and the project's.
    assert.deepEqual(base.env, {
      UB_FRAMEWORK_SQL: '/fw/sql',
      UB_DB_DIR: join(unobase, 'db'),
    });

    writeFileSync(envFile, 'UB_DB_PORT=10302\n');
    writeFileSync(join(unobase, 'compose.yaml'), 'services: {}\n');
    writeFileSync(join(unobase, 'compose.override.yaml'), 'services: {}\n');
    const own = composeCommand(project, '/fw/sql');
    assert.deepEqual(own.args.slice(5), [
      '--env-file',
      envFile,
      '--file',
      FRAMEWORK_COMPOSE,
      '--file',
      join(unobase, 'compose.yaml'),
      '--file',
      join(unobase, 'compose.override.yaml'),
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the framework's compose.yaml: the project's services, never its apps (like Supabase's)", () => {
  const file = parse(readFileSync(FRAMEWORK_COMPOSE, 'utf8'));
  assert.deepEqual(Object.keys(file.services), [
    'postgres',
    'migrate-framework',
    'migrate',
    'rustfs',
    'mailpit',
    'keycloak',
  ]);
  // Keycloak only when asked for, with the project's realms (unobase/keycloak/).
  assert.deepEqual(file.services.keycloak.profiles, ['keycloak']);
  assert.deepEqual(file.services.keycloak.volumes, ['./keycloak:/opt/keycloak/data/import:ro']);
  // The SQL from the unobase command; the ports from the project's .env.
  assert.deepEqual(
    file['x-flyway'].volumes.map((v: { source: string; target: string }) => [v.source, v.target]),
    [
      ['${UB_FRAMEWORK_SQL:?run it with the unobase command}', '/framework'],
      ['${UB_DB_DIR:?run it with the unobase command}', '/db'],
    ],
  );
  assert.deepEqual(file.services.postgres.ports, ['${UB_DB_PORT}:5432']);
});

test("unobase env --env: an environment's settings for its deployment, its secrets named", () => {
  const config = checkConfig(
    parseToml(`project = "shop"
ports = 10300

[settings]
UB_EMAIL_FROM = "Shop <no-reply@shop.com>"

[environments.production]
secrets = ["UB_DB_APP_PASSWORD", "UB_DB_MIGRATION_PASSWORD", "UB_AUTH_SECRET"]

[environments.production.settings]
UB_APP_URL = "https://shop.com"
UB_DB_HOST = "db.shop.com"
UB_DB_NAME = "shop"
UB_DB_APP_USER = "shop_app"
UB_DB_MIGRATION_USER = "shop_owner"
`),
    'config.toml',
  );
  const project: Project = {
    dir: '/p',
    unobase: '/p/unobase',
    db: '/p/unobase/db',
    name: 'shop',
    config,
    env: {},
    envFile: '',
  };
  assert.equal(
    environmentOutput(project, 'production'),
    [
      '# production: its settings, from unobase/config.toml.',
      '# Its secrets, from its own store: UB_DB_APP_PASSWORD, UB_DB_MIGRATION_PASSWORD, UB_AUTH_SECRET.',
      'UB_ENV=production',
      'UB_EMAIL_FROM=Shop <no-reply@shop.com>',
      'UB_APP_URL=https://shop.com',
      'UB_DB_HOST=db.shop.com',
      'UB_DB_NAME=shop',
      'UB_DB_APP_USER=shop_app',
      'UB_DB_MIGRATION_USER=shop_owner',
      '',
    ].join('\n'),
  );
  const json = JSON.parse(environmentOutput(project, 'production', 'json'));
  assert.deepEqual(json.secrets, ['UB_DB_APP_PASSWORD', 'UB_DB_MIGRATION_PASSWORD', 'UB_AUTH_SECRET']);
  assert.equal(json.settings.UB_DB_HOST, 'db.shop.com');
  // local: the worked-out values; never checked against a deployment's needs.
  assert.match(environmentOutput(project, 'local'), /^UB_DB_PORT=10302$/m);
  assert.throws(() => environmentOutput(project, 'production', 'yaml'), /--format must be dotenv or json/);
});
