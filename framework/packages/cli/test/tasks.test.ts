import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { parse } from 'yaml';

import { checkProjectFile } from '@unobase/core/settings';

import { type Config, parseProjectText } from '../src/config.ts';
import type { Project } from '../src/project.ts';
import { apiTypesCommand, composeCommand, configReport, dbTypesCommand, flywayRuns, FRAMEWORK_COMPOSE } from '../src/tasks.ts';

const ENV = {
  'db.host': 'localhost',
  'db.port': '10302',
  'db.name': 'shop',
  'db.migration-user': 'shop_owner',
  'db.migration-password': 'owner-secret',
  'db.app-user': 'shop_app',
  'db.app-password': 'app-secret',
};

const CONFIG: Config = { file: 'unobase.yaml', project: 'shop', settings: {}, environments: {}, sources: {} };

const slash = (path: string) => path.replaceAll('\\', '/');

test('migrate --flyway: the same two runs as the migrate services, at the database from this machine', () => {
  const project: Project = {
    dir: join('/p', 'shop'),
    unobase: join('/p', 'shop', 'unobase'),
    db: join('/p', 'shop', 'unobase', 'db'),
    name: 'shop',
    config: CONFIG,
    env: ENV,
    configFile: join('/p', 'shop', 'unobase', 'unobase.yaml'),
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
    FLYWAY_DEFAULT_SCHEMA: 'protected',
    FLYWAY_SCHEMAS: 'protected',
  });
});

test("migrate --flyway: UB_ENV's database and seeds, from the files; the project's own environment needs its seeds folder", () => {
  const dir = mkdtempSync(join(tmpdir(), 'ub-flyway-'));
  const before = process.env['UB_ENV'];
  // The environment, from UB_ENV (as the backend).
  const runs = (env: string, settings: Record<string, string> = {}) => {
    process.env['UB_ENV'] = env;
    return flywayRuns(project(settings), '/fw');
  };
  const project = (env: Record<string, string>): Project => ({
    dir,
    unobase: join(dir, 'unobase'),
    db: join(dir, 'unobase', 'db'),
    name: 'p',
    config: {
      ...CONFIG,
      settings: {
        db: {
          host: 'db.internal',
          port: '5432',
          name: 'shop',
          'app-user': 'shop_app',
          'app-password': 'x',
          'migration-user': 'shop_owner',
          'migration-password': '${SHOP_OWNER_PASSWORD}',
        },
      },
    },
    env: { ...ENV, ...env },
    configFile: join(dir, 'unobase', 'unobase.yaml'),
  });
  try {
    // Another environment: its database as the files say, ${…} from this machine's variables.
    process.env['SHOP_OWNER_PASSWORD'] = 'prod-secret';
    const [framework, own] = runs('staging');
    assert.equal(framework!['FLYWAY_URL'], 'jdbc:postgresql://db.internal:5432/shop');
    assert.equal(framework!['FLYWAY_PASSWORD'], 'prod-secret');
    assert.match(own!['FLYWAY_LOCATIONS']!, /\/db\/seeds\/shared,filesystem:.*\/db\/seeds\/staging$/);
    // No seeds in production: the project's migrations, functions and policies only.
    assert.match(runs('production')[1]!['FLYWAY_LOCATIONS']!, /\/db\/policies$/);
    assert.throws(() => runs('qa'), /UB_ENV=qa: no unobase\/db\/seeds\/qa\/ folder/);
    mkdirSync(join(dir, 'unobase', 'db', 'seeds', 'qa'), { recursive: true });
    assert.match(runs('qa')[1]!['FLYWAY_LOCATIONS']!, /\/db\/seeds\/qa$/);
    assert.throws(() => runs('local', { 'db.migration-user': '' }), /db\.migration-user is empty/);
  } finally {
    delete process.env['SHOP_OWNER_PASSWORD'];
    if (before === undefined) delete process.env['UB_ENV'];
    else process.env['UB_ENV'] = before;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compose: the framework's compose.yaml, the project's on top, its name, settings and folders", () => {
  const dir = mkdtempSync(join(tmpdir(), 'ub-compose-'));
  try {
    const unobase = join(dir, 'unobase');
    mkdirSync(join(unobase, 'db'), { recursive: true });
    const configFile = join(unobase, 'unobase.yaml');
    const env = {
      ...ENV,
      // A real server's port: not Mailpit's.
      'email.smtp.port': '587',
      'services.mailpit-smtp': '10306',
      'storage.s3.endpoint': 'http://localhost:10303',
      'storage.s3.access-key': 'shop_s3_local',
      'storage.s3.secret-key': 'shop_s3_local_secret',
      'services.s3-console': '10304',
      'services.mailpit': '10305',
      'services.keycloak': '10307',
    };
    const project: Project = { dir, unobase, db: join(unobase, 'db'), name: 'shop', config: CONFIG, env, configFile };
    const base = composeCommand(project, '/fw/sql');
    // Docker runs in unobase/, where the commands run: `unobase compose --env-file x.env` reads unobase/x.env.
    assert.equal(base.cwd, unobase);
    // No compose.yaml of its own: the framework's file only.
    assert.deepEqual(base.args, [
      'compose',
      '--project-name',
      'shop',
      '--project-directory',
      unobase,
      '--file',
      FRAMEWORK_COMPOSE,
    ]);
    // compose.yaml's own variables (no file), from the local settings: the database and its accounts, RustFS's keys
    // and S3 port, the ports; and where the SQL is: the framework's and the project's.
    assert.deepEqual(base.env, {
      UB_DB_NAME: env['db.name'],
      UB_DB_APP_USER: env['db.app-user'],
      UB_DB_APP_PASSWORD: env['db.app-password'],
      UB_DB_MIGRATION_USER: env['db.migration-user'],
      UB_DB_MIGRATION_PASSWORD: env['db.migration-password'],
      UB_STORAGE_S3_ACCESS_KEY: env['storage.s3.access-key'],
      UB_STORAGE_S3_SECRET_KEY: env['storage.s3.secret-key'],
      UB_DB_PORT: env['db.port'],
      UB_SERVICES_MAILPIT_SMTP: '10306',
      UB_SERVICES_S3_CONSOLE: env['services.s3-console'],
      UB_SERVICES_MAILPIT: env['services.mailpit'],
      UB_SERVICES_KEYCLOAK: env['services.keycloak'],
      UB_S3_PORT: '10303',
      UB_FRAMEWORK_SQL: '/fw/sql',
      UB_DB_DIR: join(unobase, 'db'),
    });

    writeFileSync(join(unobase, 'compose.yaml'), 'services: {}\n');
    writeFileSync(join(unobase, 'compose.override.yaml'), 'services: {}\n');
    const own = composeCommand(project, '/fw/sql');
    assert.deepEqual(own.args.slice(5), [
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
  // The SQL, the ports and the accounts from the unobase command.
  assert.deepEqual(
    file['x-flyway'].volumes.map((v: { source: string; target: string }) => [v.source, v.target]),
    [
      ['${UB_FRAMEWORK_SQL:?run it with the unobase command}', '/framework'],
      ['${UB_DB_DIR:?run it with the unobase command}', '/db'],
    ],
  );
  assert.deepEqual(file.services.postgres.ports, ['${UB_DB_PORT}:5432']);
});

test("unobase config --env: an environment's settings as written, the variables its deployment provides", () => {
  const config = checkProjectFile(
    parseProjectText(`project: shop

environments:
  production:
    frontend:
      url: https://shop.com
    backend:
      url: https://shop.com
      port: 3000
    db:
      host: db.shop.com
      port: 5432
      name: shop
      app-user: shop_app
      app-password: \${SHOP_DB_PASSWORD}
      migration-user: shop_owner
      migration-password: \${SHOP_DB_OWNER_PASSWORD}
      ssl: require
      pool-size: 10
    auth:
      mode: default
      secret: \${SHOP_AUTH_SECRET}
      cookie-secure: true
      rate-limit:
        enabled: true
        login: 10
        signup: 5
        authorize: 30
        token: 20
        userinfo: 60
      password-login: true
    email:
      from: \${SHOP_EMAIL_FROM:Shop <no-reply@shop.com>}
    storage:
      type: local
      max-file-size-mb: 10
      local:
        path: data/storage
    realtime:
      retention-hours: 24
    jobs:
      concurrency: 2
      retention-days: 7
  staging:
    frontend:
      url: https://staging.shop.com
`),
    'unobase.yaml',
  );
  const project: Project = {
    dir: '/p',
    unobase: '/p/unobase',
    db: '/p/unobase/db',
    name: 'shop',
    config,
    env: {},
    configFile: '/p/unobase/unobase.yaml',
  };
  assert.equal(
    configReport(project, 'production'),
    [
      'production (unobase/unobase.yaml):',
      '  auth.cookie-secure         true',
      '  auth.mode                  default',
      '  auth.password-login        true',
      '  auth.rate-limit.authorize  30',
      '  auth.rate-limit.enabled    true',
      '  auth.rate-limit.login      10',
      '  auth.rate-limit.signup     5',
      '  auth.rate-limit.token      20',
      '  auth.rate-limit.userinfo   60',
      '  auth.secret                ${SHOP_AUTH_SECRET}',
      '  backend.port               3000',
      '  backend.url                https://shop.com',
      '  db.app-password            ${SHOP_DB_PASSWORD}',
      '  db.app-user                shop_app',
      '  db.host                    db.shop.com',
      '  db.migration-password      ${SHOP_DB_OWNER_PASSWORD}',
      '  db.migration-user          shop_owner',
      '  db.name                    shop',
      '  db.pool-size               10',
      '  db.port                    5432',
      '  db.ssl                     require',
      '  email.from                 ${SHOP_EMAIL_FROM:Shop <no-reply@shop.com>}',
      '  frontend.url               https://shop.com',
      '  jobs.concurrency           2',
      '  jobs.retention-days        7',
      '  realtime.retention-hours   24',
      '  storage.local.path         data/storage',
      '  storage.max-file-size-mb   10',
      '  storage.type               local',
      '',
      'Its deployment provides: UB_ENV=production, SHOP_DB_PASSWORD, SHOP_DB_OWNER_PASSWORD, SHOP_AUTH_SECRET, SHOP_EMAIL_FROM (default Shop <no-reply@shop.com>).',
      '',
    ].join('\n'),
  );
  const json = JSON.parse(configReport(project, 'production', 'json'));
  assert.equal(json.settings['db.host'], 'db.shop.com');
  assert.deepEqual(json.variables[0], { name: 'SHOP_DB_PASSWORD' });
  assert.throws(
    () => configReport(project, 'staging'),
    /environments\.staging in unobase\/unobase\.yaml: backend.url, backend\.port, db\.host, .* required, written or as \$\{NAME\}/,
  );
  // local: checked like any other, nothing made up for it.
  assert.throws(
    () => configReport({ ...project, config: { ...config, environments: { local: {} } } }, 'local'),
    /unobase\/unobase\.yaml or unobase\/unobase-local\.yaml: frontend.url, backend.url, .* required/,
  );
  assert.throws(() => configReport(project, 'production', 'yaml'), /--format must be text or json/);
  assert.throws(
    () => configReport(project, 'qa'),
    /no settings for "qa": none in unobase\.yaml, no unobase-qa\.yaml next to it, no environments\.qa/,
  );
});

test("api-types reads every path from the Unobase folder, where it runs: the flags' and unobase.yaml's", () => {
  const config = checkProjectFile(
    parseProjectText(`project: shop
api-types:
  out: ../frontend/src/app/api-types.ts
  name: ShopFunctions
  endpoints: ShopEndpoints
  spec: ../backend/openapi.yaml
`),
    'unobase.yaml',
  );
  const unobase = join(tmpdir(), 'shop', 'unobase');
  const project: Project = {
    dir: join(tmpdir(), 'shop'),
    unobase,
    db: join(unobase, 'db'),
    name: 'shop',
    config,
    env: { 'db.port': '10302' },
    configFile: join(unobase, 'unobase.yaml'),
  };
  const fromSettings = apiTypesCommand(project, {});
  assert.equal(fromSettings.cwd, unobase, 'run in the Unobase folder');
  const out = (command: { cwd: string; args: string[] }) => resolve(command.cwd, command.args[command.args.indexOf('--out') + 1]!);
  assert.equal(out(fromSettings), join(tmpdir(), 'shop', 'frontend', 'src', 'app', 'api-types.ts'));
  assert.deepEqual(fromSettings.args.slice(fromSettings.args.indexOf('--name'), fromSettings.args.indexOf('--name') + 2), ['--name', 'ShopFunctions']);
  const flag = (command: { args: string[] }, name: string) => command.args[command.args.indexOf(name) + 1];
  assert.equal(flag(fromSettings, '--spec'), join(tmpdir(), 'shop', 'backend', 'openapi.yaml'));
  // Its settings, as a backend's: a config.yaml the command writes (the local ones), never variables.
  assert.equal(flag(fromSettings, '--config'), join(unobase, 'data', 'api-types', 'config.yaml'));
  assert.ok(Object.keys(fromSettings.env).every((name) => !name.includes('.')), 'no setting as a variable');
  // The flags win, from the same folder.
  const fromFlags = apiTypesCommand(project, { out: 'types.ts', spec: 'openapi.yaml' });
  assert.equal(out(fromFlags), join(unobase, 'types.ts'));
  assert.equal(flag(fromFlags, '--spec'), join(unobase, 'openapi.yaml'));
});

test("db-types: the backend's types, written where unobase.yaml's db-types.out says, from the Unobase folder", () => {
  const config = checkProjectFile(parseProjectText('project: shop\ndb-types:\n  out: ../backend/src/db-types.ts\n'), 'unobase.yaml');
  const unobase = join(tmpdir(), 'shop', 'unobase');
  const project: Project = {
    dir: join(tmpdir(), 'shop'),
    unobase,
    db: join(unobase, 'db'),
    name: 'shop',
    config,
    env: { 'db.port': '10302' },
    configFile: join(unobase, 'unobase.yaml'),
  };
  const flag = (command: { args: string[] }, name: string) => command.args[command.args.indexOf(name) + 1];
  const fromSettings = dbTypesCommand(project, {});
  assert.equal(fromSettings.cwd, unobase, 'run in the Unobase folder');
  assert.match(fromSettings.args[0]!, /db-types\.(ts|js)$/);
  assert.equal(resolve(unobase, flag(fromSettings, '--out')!), join(tmpdir(), 'shop', 'backend', 'src', 'db-types.ts'));
  assert.equal(flag(fromSettings, '--command'), 'unobase db-types');
  // The local database's settings, as a backend's, in a config.yaml of its own.
  assert.equal(flag(fromSettings, '--config'), join(unobase, 'data', 'db-types', 'config.yaml'));
  assert.ok(!fromSettings.args.includes('--check'));
  // The flag wins; --check.
  const fromFlags = dbTypesCommand(project, { out: 'types.ts', check: true });
  assert.equal(resolve(unobase, flag(fromFlags, '--out')!), join(unobase, 'types.ts'));
  assert.ok(fromFlags.args.includes('--check'));
  // Nowhere to write: said so.
  assert.throws(
    () => dbTypesCommand({ ...project, config: checkProjectFile(parseProjectText('project: shop\n'), 'unobase.yaml') }, {}),
    /Where should the types go\? Pass --out <file\.ts>, or set it in unobase\/unobase\.yaml: db-types: \{ out \}/,
  );
  // Only out.
  assert.throws(
    () => checkProjectFile(parseProjectText('project: shop\ndb-types:\n  name: X\n'), 'unobase.yaml'),
    /db-types: unknown key "name" \(out\)/,
  );
});
