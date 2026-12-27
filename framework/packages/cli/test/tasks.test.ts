import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { parse } from 'yaml';

import { checkProjectFile } from '@unobase/core/settings';

import { type Config, parseProjectText } from '../src/config.ts';
import type { Project } from '../src/project.ts';
import { CliError } from '../src/project.ts';
import {
  composeCommand,
  configReport,
  flywayRuns,
  FRAMEWORK_COMPOSE,
  imageArgs,
  migrate,
  TESTED_POSTGRES,
  type MigrateSteps,
} from '../src/tasks.ts';

const ENV = {
  'db.host': 'localhost',
  'db.port': '10302',
  'db.name': 'shop',
  'db.migration-user': 'shop_owner',
  'db.migration-password': 'owner-secret',
  'db.app-user': 'shop_app',
  'db.app-password': 'app-secret',
  'db.ssl': 'disable',
};

const CONFIG: Config = { file: 'unobase.yaml', project: 'shop', settings: {}, environments: {}, sources: {} };

const slash = (path: string) => path.replaceAll('\\', '/');

test('migrate: the same two Flyway runs as the migrate services, at the database from this machine', () => {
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
    FLYWAY_URL: 'jdbc:postgresql://localhost:10302/shop?sslmode=disable',
    FLYWAY_USER: 'shop_owner',
    FLYWAY_PASSWORD: 'owner-secret',
    FLYWAY_CREATE_SCHEMAS: 'true',
    // A deleted function or seed file (repeatable) doesn't stop a database that ran it; a versioned one still does.
    FLYWAY_IGNORE_MIGRATION_PATTERNS: '*:future,repeatable:missing',
    // Only in the framework's callbacks: ${…} is text in the project's SQL.
    FLYWAY_PLACEHOLDER_PREFIX: '${ub:',
    FLYWAY_PLACEHOLDERS_APP_USER: 'shop_app',
    FLYWAY_PLACEHOLDERS_APP_PASSWORD: 'app-secret',
    REDGATE_DISABLE_TELEMETRY: 'true',
  };
  const fw = slash(join('/fw', 'sql'));
  const db = slash(join('/p', 'shop', 'unobase', 'db'));
  assert.deepEqual(framework, {
    ...shared,
    FLYWAY_LOCATIONS: `filesystem:${fw}/callbacks,filesystem:${fw}/migrations,filesystem:${fw}/functions`,
    FLYWAY_DEFAULT_SCHEMA: 'ub',
    FLYWAY_SCHEMAS: 'ub',
  });
  assert.deepEqual(own, {
    ...shared,
    FLYWAY_LOCATIONS: [
      `filesystem:${fw}/callbacks`,
      ...['migrations', 'functions', 'seeds/shared', 'seeds/local'].map((f) => `filesystem:${db}/${f}`),
    ].join(','),
    FLYWAY_DEFAULT_SCHEMA: 'public',
    FLYWAY_SCHEMAS: 'public',
    FLYWAY_BASELINE_ON_MIGRATE: 'true',
    FLYWAY_BASELINE_VERSION: '0',
  });
});

test("migrate: UB_ENV's database and seeds, from the files; the project's own environment needs its seeds folder", () => {
  const dir = mkdtempSync(join(tmpdir(), 'ub-flyway-'));
  const runs = (env: string, settings: Record<string, string> = {}) => flywayRuns(project(settings), '/fw', env);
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
          ssl: 'verify-full',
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
    assert.match(framework!['FLYWAY_URL']!, /^jdbc:postgresql:\/\/db\.internal:5432\/shop\?sslmode=verify-full&/);
    assert.equal(framework!['FLYWAY_PASSWORD'], 'prod-secret');
    assert.match(own!['FLYWAY_LOCATIONS']!, /\/db\/seeds\/shared,filesystem:.*\/db\/seeds\/staging$/);
    // No seeds in production: the project's migrations and functions only (policies are in migrations).
    assert.match(runs('production')[1]!['FLYWAY_LOCATIONS']!, /\/db\/migrations,filesystem:.*\/db\/functions$/);
    assert.throws(() => runs('qa'), /UB_ENV=qa: no unobase\/db\/seeds\/qa\/ folder/);
    mkdirSync(join(dir, 'unobase', 'db', 'seeds', 'qa'), { recursive: true });
    assert.match(runs('qa')[1]!['FLYWAY_LOCATIONS']!, /\/db\/seeds\/qa$/);
    assert.throws(() => runs('local', { 'db.migration-user': '' }), /db\.migration-user is empty/);
  } finally {
    delete process.env['SHOP_OWNER_PASSWORD'];
    rmSync(dir, { recursive: true, force: true });
  }
});

test("migrate: another environment needs only the database's secrets, not the app's (the migrate job has no others)", () => {
  const project = (password: string | undefined): Project => {
    if (password === undefined) delete process.env['SHOP_OWNER_PASSWORD'];
    else process.env['SHOP_OWNER_PASSWORD'] = password;
    return {
      ...migrating('download').project,
      config: {
        ...CONFIG,
        settings: {
          db: { ...Object.fromEntries(Object.entries(ENV).map(([k, v]) => [k.slice(3), v])), 'migration-password': '${SHOP_OWNER_PASSWORD}' },
          auth: { secret: '${SHOP_AUTH_SECRET}' },
          email: { smtp: { password: '${SHOP_SMTP_PASSWORD}' } },
        },
      },
    };
  };
  try {
    const [framework] = flywayRuns(project('prod-secret'), '/fw', 'production');
    assert.equal(framework!['FLYWAY_PASSWORD'], 'prod-secret');
    assert.throws(() => flywayRuns(project(undefined), '/fw', 'production'), /db\.migration-password: \$\{SHOP_OWNER_PASSWORD\} is not set/);
  } finally {
    delete process.env['SHOP_OWNER_PASSWORD'];
  }
});

test("migrate: TLS as db.ssl says, the backend's: verify-full checks the server's certificate with Node's authorities, in a file", () => {
  const url = (ssl: string) =>
    flywayRuns({ ...migrating('download').project, env: { ...ENV, 'db.ssl': ssl } }, '/fw', 'local', '/db', 'C:\\my files\\a.pem')[0]!['FLYWAY_URL'];
  assert.equal(url('disable'), 'jdbc:postgresql://localhost:10302/shop?sslmode=disable');
  assert.equal(url('require'), 'jdbc:postgresql://localhost:10302/shop?sslmode=require');
  assert.equal(
    url('verify-full'),
    'jdbc:postgresql://localhost:10302/shop?sslmode=verify-full&sslrootcert=C%3A%2Fmy%20files%2Fa.pem',
  );
});

test("the PostgreSQL migrate warns about any other than: the one the framework's services run", () => {
  assert.match(readFileSync(FRAMEWORK_COMPOSE, 'utf8'), new RegExp(`image: postgres:${TESTED_POSTGRES}$`, 'm'));
});

test("docker run's arguments: the folders read-only, the settings by name; on Linux the machine's network (localhost, a tunnel)", () => {
  const settings = { FLYWAY_URL: 'jdbc:postgresql://localhost:5432/shop', FLYWAY_PASSWORD: 'secret' };
  const mounts = { framework: '/fw/sql', db: '/p/unobase/db' };
  const common = ['-v', '/fw/sql:/framework:ro', '-v', '/p/unobase/db:/db:ro', '-e', 'FLYWAY_URL', '-e', 'FLYWAY_PASSWORD', 'flyway/flyway:13.15.0-alpine', 'migrate'];
  assert.deepEqual(imageArgs(settings, mounts, 'linux'), ['run', '--rm', '--network', 'host', ...common]);
  // Docker Desktop (Windows, macOS): its own network; the machine is host.docker.internal there.
  assert.deepEqual(imageArgs(settings, mounts, 'win32'), ['run', '--rm', ...common]);
  assert.deepEqual(imageArgs(settings, mounts, 'darwin'), ['run', '--rm', ...common]);
  assert.ok(!imageArgs(settings, mounts, 'linux').includes('secret'), 'no value on the command line');
  // verify-full: the authorities too.
  assert.ok(imageArgs(settings, { ...mounts, authorities: '/tmp/a.pem' }, 'linux').includes('/tmp/a.pem:/authorities.pem:ro'));
});

/** A project whose settings say migrate.runner (or nothing), and what migrate did with it. */
function migrating(runner: string | undefined, written: Config['settings'] = {}, orphans: string[] = [], uncalled: string[] = [], stillPublic: string[] = []) {
  const done: string[] = [];
  const project: Project = {
    dir: join('/p', 'shop'),
    unobase: join('/p', 'shop', 'unobase'),
    db: join('/p', 'shop', 'unobase', 'db'),
    name: 'shop',
    config: { ...CONFIG, settings: written },
    env: runner === undefined ? ENV : { ...ENV, 'migrate.runner': runner },
    configFile: join('/p', 'shop', 'unobase', 'unobase.yaml'),
  };
  const steps: MigrateSteps = {
    services: () => {
      done.push('services');
      return ['migrate-framework', 'migrate', 'postgres'];
    },
    service: (_project, name) => void done.push(`service ${name}`),
    install: async () => {
      done.push('install');
      return '/cache/flyway';
    },
    flyway: (executable, settings) => void done.push(`${executable} migrate ${settings['FLYWAY_DEFAULT_SCHEMA']} ${settings['FLYWAY_URL']}`),
    image: (settings, mounts) =>
      void done.push(
        `image migrate ${settings['FLYWAY_DEFAULT_SCHEMA']} ${settings['FLYWAY_URL']} ${settings['FLYWAY_LOCATIONS']} ${slash(mounts.framework)} ${slash(mounts.db)}`,
      ),
    frameworkSql: () => '/fw/sql',
    functions: async (settings, _project, environment) => {
      if (orphans.length > 0) done.push(`orphans ${environment} ${settings['db.host']}:${settings['db.port']}/${settings['db.name']}`);
      return { withoutFile: orphans, uncalled, stillPublic };
    },
    // On a real database: commands.it.ts.
    ready: async () => [],
    blocked: async () => null,
    log: () => {},
    warn: (line) => void done.push(`warn ${line}`),
  };
  return { done, project, run: () => migrate(project, steps) };
}

test('migrate.runner: docker, the migrate services; download, no Docker (nor its list of services): Flyway installed if needed, then the same two runs', async () => {
  const docker = migrating('docker');
  await docker.run();
  assert.deepEqual(docker.done, ['services', 'service migrate-framework', 'service migrate']);
  const download = migrating('download');
  await download.run();
  assert.deepEqual(download.done, [
    'install',
    '/cache/flyway migrate ub jdbc:postgresql://localhost:10302/shop?sslmode=disable',
    '/cache/flyway migrate public jdbc:postgresql://localhost:10302/shop?sslmode=disable',
  ]);
});

test('migrate.runner: written, docker or download; docker, another environment: the image run with the same settings', async () => {
  await assert.rejects(migrating(undefined).run(), (e: Error) => e instanceof CliError && /migrate\.runner is not set for local: docker or download/.test(e.message));
  await assert.rejects(migrating('podman').run(), (e: Error) => e instanceof CliError && /migrate\.runner must be docker or download, got: podman/.test(e.message));
  const before = process.env['UB_ENV'];
  process.env['UB_ENV'] = 'production';
  try {
    // The production environment's runner and database, as the files write them (Linux arm64: no download, the image).
    const docker = migrating(undefined, {
      migrate: { runner: 'docker' },
      db: { ...Object.fromEntries(Object.entries(ENV).map(([k, v]) => [k.slice(3), v])), host: 'db.shop.com', ssl: 'verify-full' },
    });
    await docker.run();
    const url = 'jdbc:postgresql://db.shop.com:10302/shop?sslmode=verify-full&sslrootcert=%2Fauthorities.pem';
    const db = slash(join('/p', 'shop', 'unobase', 'db'));
    assert.deepEqual(docker.done, [
      `image migrate ub ${url} filesystem:/framework/callbacks,filesystem:/framework/migrations,filesystem:/framework/functions /fw/sql ${db}`,
      `image migrate public ${url} filesystem:/framework/callbacks,filesystem:/db/migrations,filesystem:/db/functions /fw/sql ${db}`,
    ]);
  } finally {
    if (before === undefined) delete process.env['UB_ENV'];
    else process.env['UB_ENV'] = before;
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
      max-body-size-kb: 1024
      function-timeout-seconds: 30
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
      '  auth.cookie-secure                true',
      '  auth.mode                         default',
      '  auth.password-login               true',
      '  auth.rate-limit.authorize         30',
      '  auth.rate-limit.enabled           true',
      '  auth.rate-limit.login             10',
      '  auth.rate-limit.signup            5',
      '  auth.rate-limit.token             20',
      '  auth.rate-limit.userinfo          60',
      '  auth.secret                       ${SHOP_AUTH_SECRET}',
      '  backend.function-timeout-seconds  30',
      '  backend.max-body-size-kb          1024',
      '  backend.port                      3000',
      '  backend.url                       https://shop.com',
      '  db.app-password                   ${SHOP_DB_PASSWORD}',
      '  db.app-user                       shop_app',
      '  db.host                           db.shop.com',
      '  db.migration-password             ${SHOP_DB_OWNER_PASSWORD}',
      '  db.migration-user                 shop_owner',
      '  db.name                           shop',
      '  db.pool-size                      10',
      '  db.port                           5432',
      '  db.ssl                            require',
      '  email.from                        ${SHOP_EMAIL_FROM:Shop <no-reply@shop.com>}',
      '  frontend.url                      https://shop.com',
      '  jobs.concurrency                  2',
      '  jobs.retention-days               7',
      '  realtime.retention-hours          24',
      '  storage.local.path                data/storage',
      '  storage.max-file-size-mb          10',
      '  storage.type                      local',
      '',
      'Its backend starts with: UB_ENV=production, SHOP_DB_PASSWORD, SHOP_AUTH_SECRET, SHOP_EMAIL_FROM (default Shop <no-reply@shop.com>).',
      'unobase migrate runs with: UB_ENV=production, SHOP_DB_PASSWORD, SHOP_DB_OWNER_PASSWORD.',
      '',
    ].join('\n'),
  );
  const json = JSON.parse(configReport(project, 'production', 'json'));
  assert.equal(json.settings['db.host'], 'db.shop.com');
  assert.deepEqual(json.variables.slice(0, 2), [
    { name: 'SHOP_DB_PASSWORD', for: ['backend', 'migrate'] },
    { name: 'SHOP_DB_OWNER_PASSWORD', for: ['migrate'] },
  ]);
  assert.throws(
    () => configReport(project, 'staging'),
    /environments\.staging in unobase\/unobase\.yaml: backend.url, backend\.port, backend\.max-body-size-kb, backend\.function-timeout-seconds, db\.host, .* required, written or as \$\{NAME\}/,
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

test('types in unobase.yaml: out, a file or a list of files, and nothing else', () => {
  const check = (text: string) => () => checkProjectFile(parseProjectText(text), 'unobase.yaml');
  assert.deepEqual(check('project: shop\ntypes:\n  out: ../shared/types.ts\n')().types, {
    out: ['../shared/types.ts'],
  });
  assert.throws(check('project: shop\ntypes:\n  out: []\n'), /types\.out must be a file or a list of files/);
  assert.throws(check('project: shop\ntypes:\n  out: { a: b }\n'), /types\.out must be a file or a list of files/);
  assert.throws(check('project: shop\ntypes:\n  spec: ../openapi.yaml\n'), /types: unknown key "spec" \(out\)/);
});

test('no policies/ folder: policies are in migrations, everywhere Flyway runs (Compose, the tests)', () => {
  const compose = readFileSync(resolve(import.meta.dirname, '../compose/compose.yaml'), 'utf8');
  const testing = readFileSync(resolve(import.meta.dirname, '../../testing/src/database.ts'), 'utf8');
  assert.ok(compose.includes('filesystem:/db/migrations,filesystem:/db/functions,filesystem:/db/seeds/shared'));
  assert.ok(!compose.includes('policies'), 'compose.yaml');
  assert.ok(!testing.includes("'policies'"), '@unobase/testing');
});

test('a deleted repeatable file is ignored everywhere Flyway runs (Compose, the tests), like the CLI', () => {
  const compose = readFileSync(resolve(import.meta.dirname, '../compose/compose.yaml'), 'utf8');
  const testing = readFileSync(resolve(import.meta.dirname, '../../testing/src/database.ts'), 'utf8');
  assert.match(compose, /^  FLYWAY_IGNORE_MIGRATION_PATTERNS: "\*:future,repeatable:missing"$/m);
  assert.match(testing, /FLYWAY_IGNORE_MIGRATION_PATTERNS: '\*:future,repeatable:missing'/);
});

test("${…} is text in the project's SQL everywhere Flyway runs (Compose, the tests), like the CLI", () => {
  const compose = readFileSync(resolve(import.meta.dirname, '../compose/compose.yaml'), 'utf8');
  const testing = readFileSync(resolve(import.meta.dirname, '../../testing/src/database.ts'), 'utf8');
  assert.match(compose, /^  FLYWAY_PLACEHOLDER_PREFIX: "\$\$\{ub:"$/m);
  assert.match(testing, /FLYWAY_PLACEHOLDER_PREFIX: '\$\{ub:'/);
});

test("each run's schema is the same everywhere Flyway runs (Compose, the tests), like the CLI", () => {
  const compose = readFileSync(resolve(import.meta.dirname, '../compose/compose.yaml'), 'utf8');
  assert.deepEqual([...compose.matchAll(/^ +FLYWAY_(?:DEFAULT_SCHEMA|SCHEMAS|TABLE|BASELINE\w+): (.+)$/gm)].map((m) => m[1]), ['ub', 'ub', 'public', 'public', '"true"', '"0"']);
  const testing = readFileSync(resolve(import.meta.dirname, '../../testing/src/database.ts'), 'utf8');
  assert.match(testing, /step === 'framework' \? 'ub' : 'public'/);
  assert.match(testing, /\{ FLYWAY_BASELINE_ON_MIGRATE: 'true', FLYWAY_BASELINE_VERSION: '0'/);
});

test('migrate, then a warning for each function no SQL file creates anymore (its file deleted, never dropped)', async () => {
  for (const runner of ['download', 'docker']) {
    const m = migrating(runner, {}, ['ub.job_old', 'fn.hello'], ['public.auth_email: not called']);
    await m.run();
    const drop = 'drop it in a migration (https://github.com/gridatek/unobase/blob/main/docs/database/database-structure.md#removing-a-function)';
    assert.deepEqual(m.done.slice(-4), [
      'orphans local localhost:10302/shop',
      `warn ub.job_old: no SQL file creates this function anymore, still in the database: ${drop}`,
      `warn fn.hello: no SQL file creates this function anymore, still exposed at /api/rpc: ${drop}`,
      'warn public.auth_email: not called',
    ], runner);
  }
});

test('migrate, then a warning for each function visitors can still call, though no SQL file says @public anymore', async () => {
  const m = migrating('download', {}, [], [], ['fn.list_products']);
  await m.run();
  assert.equal(
    m.done.at(-1),
    'warn fn.list_products: visitors can still call it: no SQL file says @public anymore, but its comment in the database does: ' +
      'write the comment again without it (https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#who-may-call-public)',
  );
});
