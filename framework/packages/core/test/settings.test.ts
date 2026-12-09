import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { TEST_SETTINGS } from '@unobase/testing/settings';

import { ConfigError, loadConfig } from '../src/config.ts';
import {
  checkProjectFile,
  configSchema,
  environmentPlace,
  environmentVariables,
  fileSettings,
  missingSettings,
  parseProjectText,
  placeholders,
  type ProjectFile,
  readProjectFile,
  requiredWords,
  runtimeVariables,
  SETTINGS,
  variableName,
} from '../src/settings.ts';

const project = (text: string): ProjectFile => checkProjectFile(parseProjectText(text), 'unobase.yaml');
const problems = (fn: () => unknown): string[] => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ConfigError) return [...e.problems];
    throw e;
  }
  return [];
};

test('each key has its variable, by the rule; every variable is different', () => {
  assert.equal(variableName('storage.s3.bucket'), 'UB_STORAGE_S3_BUCKET');
  assert.equal(variableName('auth.two-factor.required-roles'), 'UB_AUTH_TWO_FACTOR_REQUIRED_ROLES');
  const names = SETTINGS.map((s) => variableName(s.key));
  assert.equal(new Set(names).size, names.length);
});

test('no setting has a value in the code: each says when it is required', () => {
  const setting = (key: string) => SETTINGS.find((s) => s.key === key)!;
  assert.ok(SETTINGS.every((s) => !('default' in s)));
  assert.equal(requiredWords(setting('server.port')), 'Required.');
  assert.equal(requiredWords(setting('storage.s3.bucket')), 'Required when storage.type is s3.');
  assert.equal(requiredWords(setting('auth.passkeys.rp-id')), 'Required when auth.passkeys.enabled is true.');
  assert.equal(requiredWords(setting('email.from')), 'Required when email.smtp.host is written.');
  assert.equal(requiredWords(setting('auth.passkeys.enabled')), '', 'a switch: off when not written');
});

test('an environment: its block as variables, lists comma-separated, every value as written', () => {
  const shop = project(`
project: shop
environments:
  production:
    frontend:
      url: https://shop.example.com
    cors-origins: [https://admin.shop.example.com, https://shop.example.com]
    db:
      host: db.example.com
      port: 05432
      ssl: verify-full
    auth:
      mode: external
      email-login:
        enabled: no
      external:
        issuer: https://accounts.example.com/auth
    storage:
      allowed-types: [image/*, application/pdf]
      s3:
        bucket:
`);
  assert.deepEqual(environmentVariables(shop, 'production', {}), {
    UB_FRONTEND_URL: 'https://shop.example.com',
    UB_CORS_ORIGINS: 'https://admin.shop.example.com,https://shop.example.com',
    UB_DB_HOST: 'db.example.com',
    UB_DB_PORT: '05432',
    UB_DB_SSL: 'verify-full',
    UB_AUTH_MODE: 'external',
    UB_AUTH_EMAIL_LOGIN_ENABLED: 'no',
    UB_AUTH_EXTERNAL_ISSUER: 'https://accounts.example.com/auth',
    UB_STORAGE_ALLOWED_TYPES: 'image/*,application/pdf',
  });
});

test('local: its block as written, like any environment: nothing added', () => {
  const shop = project(`
project: my-shop
environments:
  local:
    frontend:
      url: http://localhost:10300
    server:
      port: 10301
    db:
      port: 10302
    storage:
      type: s3
      s3:
        endpoint: http://localhost:10303
    email:
      from: My Shop <shop@localhost>
      smtp:
        port: 10306
    services:
      mailpit: 10305
`);
  const local = environmentVariables(shop, 'local', {});
  assert.equal(local['UB_SERVER_PORT'], '10301');
  assert.equal(local['UB_DB_PORT'], '10302');
  assert.equal(local['UB_FRONTEND_URL'], 'http://localhost:10300');
  assert.equal(local['UB_STORAGE_S3_ENDPOINT'], 'http://localhost:10303');
  for (const variable of [
    'UB_DB_NAME',
    'UB_DB_APP_USER',
    'UB_CORS_ORIGINS',
    'UB_STORAGE_S3_BUCKET',
    'UB_AUTH_SECRET',
  ]) {
    assert.equal(local[variable], undefined, `${variable}: not made up`);
  }
  assert.equal(local['UB_EMAIL_SMTP_PORT'], '10306');
  assert.equal(local['UB_SERVICES_MAILPIT'], '10305');
  assert.equal(local['UB_STORAGE_TYPE'], 's3');
  assert.equal(local['UB_EMAIL_FROM'], 'My Shop <shop@localhost>');
  // Nothing worked out for another environment.
  const other = project('project: shop\nenvironments:\n  staging:\n');
  assert.deepEqual(environmentVariables(other, 'staging', {}), {});
  assert.deepEqual(
    problems(() => environmentVariables(other, 'qa', {})),
    ['no settings for "qa": none in unobase.yaml, no unobase-qa.yaml next to it, no environments.qa'],
  );
});

test('${NAME} and ${NAME:default}: from the environment; a missing one is named', () => {
  const shop = project(`
project: shop
environments:
  production:
    frontend:
      url: \${APP_URL:https://shop.example.com}
    db:
      app-password: \${SHOP_DB_PASSWORD}
      migration-password: \${SHOP_DB_OWNER_PASSWORD}
    auth:
      secret: prefix-\${SHOP_SECRET}
`);
  assert.deepEqual(placeholders(shop, 'production'), [
    { name: 'APP_URL', default: 'https://shop.example.com' },
    { name: 'SHOP_DB_PASSWORD' },
    { name: 'SHOP_DB_OWNER_PASSWORD' },
    { name: 'SHOP_SECRET' },
  ]);
  const env = { SHOP_DB_PASSWORD: 'p1', SHOP_DB_OWNER_PASSWORD: 'p2', SHOP_SECRET: 's' };
  const resolved = environmentVariables(shop, 'production', env);
  assert.equal(resolved['UB_FRONTEND_URL'], 'https://shop.example.com');
  assert.equal(resolved['UB_DB_APP_PASSWORD'], 'p1');
  assert.equal(resolved['UB_AUTH_SECRET'], 'prefix-s');
  assert.deepEqual(
    problems(() => environmentVariables(shop, 'production', { SHOP_SECRET: 's' })),
    [
      'db.app-password: ${SHOP_DB_PASSWORD} is not set (environments.production in unobase.yaml)',
      'db.migration-password: ${SHOP_DB_OWNER_PASSWORD} is not set (environments.production in unobase.yaml)',
    ],
  );
  // Left as written: a deployment's check.
  assert.equal(environmentVariables(shop, 'production', null)['UB_DB_APP_PASSWORD'], '${SHOP_DB_PASSWORD}');
});

test('the file is checked: unknown keys and settings, shapes, names; the services local only', () => {
  const base = 'project: shop\n';
  assert.deepEqual(
    problems(() => project(`${base}port: 1`)),
    [
      'unobase.yaml: port: unknown setting (the sections: frontend, backend, cors-origins, server, db, auth, email, storage, realtime, jobs, services)',
    ],
  );
  // The frontend's URL moved: where it is now.
  assert.deepEqual(problems(() => project(`${base}app-url: https://shop.com`)), [
    'unobase.yaml: app-url: now frontend.url (frontend: url, config-dir, auth-client-id)',
  ]);
  assert.deepEqual(
    problems(() => project(`${base}environments:\n  local:\n    app-url: http://localhost:10300`)),
    ['unobase.yaml: environments.local.app-url: now frontend.url (frontend: url, config-dir, auth-client-id)'],
  );
  assert.deepEqual(problems(() => project(`${base}backend-url: https://shop.com`)), [
    'unobase.yaml: backend-url: now backend.url (backend: url, config-dir)',
  ]);
  assert.match(problems(() => project('project: Shop'))[0]!, /project must be/);
  assert.match(
    problems(() => project('project: shop\nports: 10300'))[0]!,
    /ports: each port is written in the local environment/,
  );
  assert.deepEqual(
    problems(() => project(`${base}environments:\n  staging:\n    services:\n      mailpit: 8025`)),
    ["unobase.yaml: environments.staging.services: local only (this machine's services)"],
  );
  assert.deepEqual(
    problems(() =>
      project(`${base}environments:
  production:
    auth:
      passkey: true
      passkeys: true
    storage:
      s3: s3
    cors-origins: https://a.example.com
    frontend:
      url: [a, b]
  shared:
`),
    ),
    [
      'unobase.yaml: environments.production.auth.passkey: unknown setting (auth: mode, secret, cookie-secure, rate-limit, password-login, require-verified-email, email-login, passkeys, two-factor, login-server, external, providers)',
      'unobase.yaml: environments.production.auth.passkeys: a section (enabled, rp-id, rp-name), not a value',
      'unobase.yaml: environments.production.storage.s3: a section (endpoint, region, bucket, public-bucket, access-key, secret-key, path-style, create-bucket), not a value',
      'unobase.yaml: environments.production.frontend.url: one value, not a list',
      'unobase.yaml: environments.shared: an environment is named like its db/seeds/<name>/ folder (not shared)',
    ],
  );
  // A list where one is expected may be written as one value too.
  assert.equal(
    environmentVariables(project(`${base}environments:\n  qa:\n    cors-origins: https://a.example.com`), 'qa', {})[
      'UB_CORS_ORIGINS'
    ],
    'https://a.example.com',
  );
});

test("unobase.yaml: the app's settings, every environment's; an environment's file changes what differs", () => {
  const files = (...list: [string, string][]) =>
    checkProjectFile(
      parseProjectText(
        [
          'project: shop',
          'frontend:',
          '  url: https://shop.example.com',
          'db:',
          '  host: ${SHOP_DB_HOST}',
          '  name: shop',
          '  pool-size: 10',
          'email:',
          '  smtp:',
          '    host: smtp.example.com',
          '    username: ${SHOP_SMTP_USERNAME}',
        ].join('\n'),
      ),
      'unobase.yaml',
      list.map(([file, text]) => ({ file, data: parseProjectText(text) })),
    );
  const shop = files([
    'unobase-local.yaml',
    [
      'frontend:',
      '  url: http://localhost:10300',
      'db:',
      '  host: localhost',
      'email:',
      '  smtp:',
      '    host: localhost',
      '    username:',
    ].join('\n'),
  ]);
  // production: no file, the app's settings as written.
  assert.deepEqual(
    environmentVariables(shop, 'production', { SHOP_DB_HOST: 'db.example.com', SHOP_SMTP_USERNAME: 'u' }),
    {
      UB_FRONTEND_URL: 'https://shop.example.com',
      UB_DB_HOST: 'db.example.com',
      UB_DB_NAME: 'shop',
      UB_DB_POOL_SIZE: '10',
      UB_EMAIL_SMTP_HOST: 'smtp.example.com',
      UB_EMAIL_SMTP_USERNAME: 'u',
    },
  );
  assert.equal(environmentPlace(shop, 'production'), 'unobase.yaml');
  assert.deepEqual(placeholders(shop, 'production'), [{ name: 'SHOP_DB_HOST' }, { name: 'SHOP_SMTP_USERNAME' }]);
  // local: the app's, then its file's on top, key by key; a key written empty is unset.
  assert.deepEqual(environmentVariables(shop, 'local', {}), {
    UB_FRONTEND_URL: 'http://localhost:10300',
    UB_DB_HOST: 'localhost',
    UB_DB_NAME: 'shop',
    UB_DB_POOL_SIZE: '10',
    UB_EMAIL_SMTP_HOST: 'localhost',
  });
  assert.equal(
    environmentPlace(shop, 'local', (file) => `unobase/${file}`),
    'unobase/unobase.yaml + unobase/unobase-local.yaml',
  );
  assert.deepEqual(placeholders(shop, 'local'), []);
  // The app's settings are checked like an environment's; this machine's services are local's only.
  assert.deepEqual(
    problems(() => project('project: shop\ndb:\n  hots: x\nservices:\n  mailpit: 10305\n')),
    [
      'unobase.yaml: db.hots: unknown setting (db: host, port, name, app-user, app-password, migration-user, migration-password, ssl, pool-size)',
      "unobase.yaml: services: local only (this machine's services): in unobase-local.yaml",
    ],
  );
});

test('an environment in its own file: unobase-<name>.yaml, checked like a block', () => {
  const files = (...list: [string, string][]) =>
    checkProjectFile(
      parseProjectText(['project: shop', 'environments:', '  local:'].join('\n')),
      'unobase.yaml',
      list.map(([file, text]) => ({ file, data: parseProjectText(text) })),
    );
  const shop = files(
    ['unobase-production.yaml', ['frontend:', '  url: https://shop.example.com', 'db:', '  name: shop'].join('\n')],
    ['unobase-qa.yml', ''],
  );
  assert.deepEqual(Object.keys(shop.environments), ['local', 'production', 'qa']);
  assert.deepEqual(shop.sources, {
    local: 'unobase.yaml',
    production: 'unobase-production.yaml',
    qa: 'unobase-qa.yml',
  });
  assert.equal(environmentPlace(shop, 'local'), 'environments.local in unobase.yaml');
  assert.equal(
    environmentPlace(shop, 'production', (file) => `unobase/${file}`),
    'unobase/unobase-production.yaml',
  );
  assert.deepEqual(environmentVariables(shop, 'production', {}), {
    UB_FRONTEND_URL: 'https://shop.example.com',
    UB_DB_NAME: 'shop',
  });
  const found = problems(() =>
    files(
      ['unobase-local.yaml', 'frontend:\n  url: x'],
      ['unobase-staging.yaml', ['services:', '  mailpit: 8025', 'db:', '  hots: x', 'project: shop'].join('\n')],
      ['unobase-staging.yml', ''],
      ['unobase-Prod.yaml', ''],
      ['unobase-shared.yaml', ''],
      ['unobase-qa.yaml', '- a list'],
    ),
  );
  const named = "an environment's file is unobase-<name>.yaml, named like its db/seeds/<name>/ folder (not shared)";
  assert.deepEqual(found, [
    'unobase-local.yaml: the local environment is in unobase.yaml too: write it in one place',
    'unobase-staging.yaml: db.hots: unknown setting (db: host, port, name, app-user, app-password, migration-user, migration-password, ssl, pool-size)',
    found[2],
    "unobase-staging.yaml: services: local only (this machine's services)",
    'unobase-staging.yml: the staging environment is in unobase-staging.yaml too: write it in one place',
    `unobase-Prod.yaml: ${named}`,
    `unobase-shared.yaml: ${named}`,
    'unobase-qa.yaml: must be a map of settings (frontend, db, auth…)',
  ]);
  assert.match(found[2]!, /^unobase-staging\.yaml: project: unknown setting \(the sections: frontend, /);
});

test('what a deployment lacks, as keys', () => {
  const shop = project(`
project: shop
environments:
  production:
    frontend:
      url: https://shop.example.com
    db:
      host: db.example.com
      name: shop
      app-user: shop_app
      app-password: \${SHOP_DB_PASSWORD}
      migration-user: shop_owner
    auth:
      mode: external
    storage:
      type: s3
`);
  assert.deepEqual(missingSettings(environmentVariables(shop, 'production', null)), [
    'backend.url',
    'server.port',
    'db.port',
    'db.migration-password',
    'db.ssl',
    'db.pool-size',
    'auth.external.issuer',
    'auth.external.audience',
    'auth.external.client-id',
    'auth.external.scope',
    'storage.max-file-size-mb',
    'storage.s3.region',
    'storage.s3.bucket',
    'storage.s3.public-bucket',
    'storage.s3.access-key',
    'storage.s3.secret-key',
    'storage.s3.path-style',
    'realtime.retention-hours',
    'jobs.concurrency',
    'jobs.retention-days',
  ]);
});

test("an environment's settings: unobase.yaml with its own file on top (what backend-config writes); of the variables, only UB_ENV, UB_DEV_MODE and the ${…}", () => {
  const dir = mkdtempSync(join(tmpdir(), 'ub-settings-'));
  try {
    mkdirSync(join(dir, 'unobase', 'db', 'seeds', 'staging'), { recursive: true });
    const file = join(dir, 'unobase', 'unobase.yaml');
    // Every value written, in both: the same, but what differs.
    const block = (
      name: string,
      url: string,
      port: number,
      host: string,
      password: string,
      secret: string,
    ) => `  ${name}:
    frontend:
      url: ${url}
    backend:
      url: ${url}
    server:
      port: ${port}
    db:
      host: ${host}
      port: ${port + 1}
      name: shop
      app-user: shop_app
      app-password: ${password}
      migration-user: shop_owner
      migration-password: x
      ssl: disable
      pool-size: 10
    auth:
      mode: default
      secret: ${secret}
      cookie-secure: false
      rate-limit: true
      password-login: true
${name === 'local' ? '      two-factor:\n        enabled: true\n        issuer: Shop\n' : ''}    storage:
      type: local
      max-file-size-mb: 10
      local:
        path: data/storage
    realtime:
      retention-hours: 24
    jobs:
      concurrency: 2
      retention-days: 7
`;
    // local in unobase.yaml, staging in its own file: either way, as Spring Boot's application-<profile>.yaml.
    writeFileSync(
      file,
      `project: shop
environments:
${block('local', 'http://localhost:10300', 10301, 'localhost', 'shop_app_local', 'shop_local_auth_secret_not_for_production')}`,
    );
    const staging = block(
      'staging',
      'https://staging.shop.example.com',
      9000,
      'db.example.com',
      '${SHOP_DB_PASSWORD}',
      '${SHOP_AUTH_SECRET}',
    );
    writeFileSync(
      join(dir, 'unobase', 'unobase-staging.yaml'),
      staging
        .split('\n')
        .slice(1)
        .map((line) => line.slice(4))
        .join('\n'),
    );
    // The backend never reads unobase.yaml: the CLI writes it a config.yaml.
    const settings = (env: Record<string, string>) => environmentVariables(readProjectFile(file), env['UB_ENV'] || 'local', env);
    const local = loadConfig({}, settings({}));
    assert.equal(local.environment, 'local');
    assert.equal(local.port, 10301);
    assert.equal(local.db.port, 10302);
    assert.equal(local.db.name, 'shop');
    assert.ok(local.auth.twoFactor);

    const env = {
      UB_ENV: 'staging',
      SHOP_DB_PASSWORD: 'secret',
      SHOP_AUTH_SECRET: 'a-staging-secret-of-at-least-32-characters',
      UB_SERVER_PORT: '9100',
    };
    const deployed = loadConfig(runtimeVariables(env), settings(env));
    assert.equal(deployed.environment, 'staging');
    assert.notEqual(deployed.port, 9100, "a setting's variable is not read");
    assert.deepEqual(runtimeVariables({ ...env, UB_DEV_MODE: 'true', UB_DB_HOST: 'x' }), {
      UB_ENV: 'staging',
      UB_DEV_MODE: 'true',
    });
    assert.equal(deployed.db.host, 'db.example.com');
    assert.equal(deployed.db.password, 'secret');
    assert.equal(deployed.auth.twoFactor, null, "local's settings are local's only");
    assert.deepEqual(
      problems(() => settings({ UB_ENV: 'staging' })),
      [
        'db.app-password: ${SHOP_DB_PASSWORD} is not set (unobase-staging.yaml)',
        'auth.secret: ${SHOP_AUTH_SECRET} is not set (unobase-staging.yaml)',
      ],
    );
    // Both places: one only.
    writeFileSync(join(dir, 'unobase', 'unobase-local.yml'), 'frontend:\n  url: http://localhost:10300\n');
    assert.deepEqual(
      problems(() => settings({})),
      [
        `${join(dir, 'unobase', 'unobase-local.yml')}: the local environment is in unobase.yaml too: write it in one place`,
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the schema: every setting, by section', () => {
  const schema = configSchema() as { properties: { environments: { additionalProperties: Record<string, any> } } };
  const block = schema.properties.environments.additionalProperties;
  const bucket = block['properties'].storage.properties.s3.properties.bucket;
  assert.doesNotMatch(bucket.description, /UB_/, 'no variable: the files only');
  assert.deepEqual(Object.keys(block['properties'].auth.properties.passkeys.properties), [
    'enabled',
    'rp-id',
    'rp-name',
  ]);
  assert.match(block['properties'].db.properties.ssl.description, /Required\.$/);
  assert.equal(block['properties'].db.properties.ssl.default, undefined, 'no value in the code');
  // The local services: in local only.
  assert.equal(block['properties'].services, undefined);
  const local = (schema.properties.environments as unknown as { properties: { local: Record<string, any> } }).properties
    .local;
  assert.deepEqual(Object.keys(local['properties'].services.properties), [
    's3-console',
    'mailpit',
    'keycloak',
    'admin',
  ]);
});

test('db.ssl and db.pool-size; storage.s3.path-style', () => {
  const required = TEST_SETTINGS;
  const config = loadConfig({
    ...required,
    UB_DB_SSL: 'require',
    UB_DB_POOL_SIZE: '25',
    UB_STORAGE_S3_PATH_STYLE: 'false',
  });
  assert.equal(config.db.ssl, 'require');
  assert.equal(config.db.poolMax, 25);
  assert.equal(config.storage.s3.pathStyle, false);
  assert.deepEqual(
    problems(() => loadConfig({ ...required, UB_DB_SSL: 'on', UB_DB_POOL_SIZE: '0' })),
    [
      'db.ssl must be one of disable, require, verify-full, got: on',
      'db.pool-size must be a number of connections (1 to 1000), got: 0',
    ],
  );
});

test("config.yaml, the backend's own file (unobase backend-config): one environment's settings, its ${…} from the variables", () => {
  const dir = mkdtempSync(join(tmpdir(), 'ub-config-yaml-'));
  try {
    const file = join(dir, 'backend', 'config.yaml');
    mkdirSync(join(dir, 'backend'));
    writeFileSync(
      file,
      [
        'frontend:',
        '  url: https://shop.example.com',
        'backend:',
        '  url: https://api.shop.example.com',
        'cors-origins: [https://shop.example.com, https://admin.shop.example.com]',
        'server:',
        '  port: ${PORT:8080}',
        'auth:',
        '  secret: ${SHOP_AUTH_SECRET}',
        'storage:',
        '  type: local',
        '  local:',
        '    path: ../unobase/data/storage',
      ].join('\n'),
    );
    const variables = fileSettings(file, { SHOP_AUTH_SECRET: 'a-secret' });
    assert.equal(variables['UB_FRONTEND_URL'], 'https://shop.example.com');
    assert.equal(variables['UB_BACKEND_URL'], 'https://api.shop.example.com');
    assert.equal(variables['UB_CORS_ORIGINS'], 'https://shop.example.com,https://admin.shop.example.com');
    assert.equal(variables['UB_SERVER_PORT'], '8080');
    assert.equal(variables['UB_AUTH_SECRET'], 'a-secret');
    // A relative folder counts from the file's folder: the one unobase.yaml's means.
    assert.equal(variables['UB_STORAGE_LOCAL_PATH'], join(dir, 'unobase', 'data', 'storage'));
    // No db/ folder: the backend doesn't check the database against the SQL files (unobase migrate keeps it current).
    assert.equal(variables['UB_DB_LOCATION'], undefined);
    // A missing variable is named; unobase.yaml's own keys aren't settings here.
    assert.match(problems(() => fileSettings(file, {}))[0]!, /auth\.secret: \$\{SHOP_AUTH_SECRET\} is not set \(.*config\.yaml\)/);
    writeFileSync(file, 'project: shop\nenvironments:\n  local:\n    server:\n      port: 1\n');
    assert.deepEqual(problems(() => fileSettings(file, {})), [
      `${file}: project: unknown setting (the sections: frontend, backend, cors-origins, server, db, auth, email, storage, realtime, jobs, services)`,
      `${file}: environments: unknown setting (the sections: frontend, backend, cors-origins, server, db, auth, email, storage, realtime, jobs, services)`,
    ]);
    // unobase.yaml (or .yml), the project's: refused, with what to do.
    for (const name of ['unobase.yaml', 'unobase.yml']) {
      const project = join(dir, 'unobase', name);
      mkdirSync(join(dir, 'unobase'), { recursive: true });
      writeFileSync(project, 'project: shop\n');
      assert.deepEqual(problems(() => fileSettings(project, {})), [
        `${project}: the backend reads its own config.yaml, never unobase.yaml: run npx unobase backend-config in the Unobase folder (--env <name> for a deployment), then point config: at the config.yaml it writes`,
      ]);
      rmSync(project);
    }
    // Read as config.yml too.
    writeFileSync(join(dir, 'backend', 'config.yml'), 'server:\n  port: 9000\n');
    assert.equal(fileSettings(join(dir, 'backend', 'config.yml'), {})['UB_SERVER_PORT'], '9000');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
