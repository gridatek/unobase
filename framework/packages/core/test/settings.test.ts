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
  environmentSettings,
  fileSettings,
  missingSettings,
  parseProjectText,
  placeholders,
  type ProjectFile,
  readProjectFile,
  requiredWords,
  runtimeVariables,
  SETTINGS,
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

/** The sections a message lists: the settings', in their order. */
const SECTIONS = [...new Set(SETTINGS.map(({ key }) => key.split('.')[0]))].join(', ');

test('each setting says when it is required', () => {
  const setting = (key: string) => SETTINGS.find((s) => s.key === key)!;
  assert.equal(requiredWords(setting('db.port')), 'Required.');
  assert.equal(requiredWords(setting('apps.<name>.port')), 'Required when its type is backend or fullstack.');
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
    apps:
      web:
        type: frontend
        url: https://shop.example.com
      dashboard-2:
        url: https://admin.shop.example.com
        main: true
    db:
      host: db.example.com
      port: 05432
      ssl: verify-full
    auth:
      mode: external
      email-login:
        enabled: no
      external:
        issuer: https://accounts.example.com/api/auth
    storage:
      allowed-types: [image/*, application/pdf]
      s3:
        bucket:
`);
  assert.deepEqual(environmentSettings(shop, 'production', {}), {
    'apps.web.type': 'frontend',
    'apps.web.url': 'https://shop.example.com',
    'apps.dashboard-2.url': 'https://admin.shop.example.com',
    'apps.dashboard-2.main': 'true',
    'db.host': 'db.example.com',
    'db.port': '05432',
    'db.ssl': 'verify-full',
    'auth.mode': 'external',
    'auth.email-login.enabled': 'no',
    'auth.external.issuer': 'https://accounts.example.com/api/auth',
    'storage.allowed-types': 'image/*,application/pdf',
  });
});

test('local: its block as written, like any environment: nothing added', () => {
  const shop = project(`
project: my-shop
environments:
  local:
    apps:
      web:
        url: http://localhost:10300
      api:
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
  const local = environmentSettings(shop, 'local', {});
  assert.equal(local['apps.api.port'], '10301');
  assert.equal(local['db.port'], '10302');
  assert.equal(local['apps.web.url'], 'http://localhost:10300');
  assert.equal(local['storage.s3.endpoint'], 'http://localhost:10303');
  for (const variable of [
    'db.name',
    'db.app-user',
    'apps.api.url',
    'storage.s3.bucket',
    'auth.secret',
  ]) {
    assert.equal(local[variable], undefined, `${variable}: not made up`);
  }
  assert.equal(local['email.smtp.port'], '10306');
  assert.equal(local['services.mailpit'], '10305');
  assert.equal(local['storage.type'], 's3');
  assert.equal(local['email.from'], 'My Shop <shop@localhost>');
  // Nothing worked out for another environment.
  const other = project('project: shop\nenvironments:\n  staging:\n');
  assert.deepEqual(environmentSettings(other, 'staging', {}), {});
  assert.deepEqual(
    problems(() => environmentSettings(other, 'qa', {})),
    ['no settings for "qa": none in unobase.yaml, no unobase-qa.yaml next to it, no environments.qa'],
  );
});

test('${NAME} and ${NAME:default}: from the environment; a missing one is named', () => {
  const shop = project(`
project: shop
environments:
  production:
    apps:
      web:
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
  const resolved = environmentSettings(shop, 'production', env);
  assert.equal(resolved['apps.web.url'], 'https://shop.example.com');
  assert.equal(resolved['db.app-password'], 'p1');
  assert.equal(resolved['auth.secret'], 'prefix-s');
  assert.deepEqual(
    problems(() => environmentSettings(shop, 'production', { SHOP_SECRET: 's' })),
    [
      'db.app-password: ${SHOP_DB_PASSWORD} is not set (environments.production in unobase.yaml)',
      'db.migration-password: ${SHOP_DB_OWNER_PASSWORD} is not set (environments.production in unobase.yaml)',
    ],
  );
  // Left as written: a deployment's check.
  assert.equal(environmentSettings(shop, 'production', null)['db.app-password'], '${SHOP_DB_PASSWORD}');
});

test('the file is checked: unknown keys and settings, shapes, names; the services local only', () => {
  const base = 'project: shop\n';
  assert.deepEqual(
    problems(() => project(`${base}port: 1`)),
    [
      `unobase.yaml: port: unknown setting (the sections: ${SECTIONS})`,
    ],
  );
  // Keys of no setting, whatever an older version called them: unknown, like any other.
  for (const [yaml, key] of [
    [`${base}app-url: https://shop.com`, 'app-url'],
    [`${base}backend-url: https://shop.com`, 'backend-url'],
    [`${base}server:\n  port: 3000`, 'server'],
    [`${base}ports: 10300`, 'ports'],
    [`${base}api-types:\n  out: a.ts`, 'api-types'],
    [`${base}db-types:\n  out: a.ts`, 'db-types'],
    [`${base}environments:\n  local:\n    services:\n      admin: 10108`, 'environments.local.services.admin'],
  ]) {
    const found = problems(() => project(yaml!));
    assert.equal(found.length, 1, yaml);
    assert.match(found[0]!, new RegExp(`^unobase\\.yaml: ${key!.replace(/\./g, '\\.')}: unknown setting \\(`), yaml);
    assert.doesNotMatch(found[0]!, /\bnow\b/, yaml);
  }
  // auth.rate-limit is a section: whether the limits are on, and each endpoint's.
  assert.deepEqual(problems(() => project(`${base}environments:\n  production:\n    auth:\n      rate-limit: true`)), [
    'unobase.yaml: environments.production.auth.rate-limit: a section (enabled, login, signup, authorize, token, userinfo), not a value',
  ]);
  assert.match(problems(() => project('project: Shop'))[0]!, /project must be/);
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
    apps:
      web:
        url: [a, b]
        prot: 3000
      Dashboard:
        type: frontend
      api: https://api.example.com
  shared:
`),
    ),
    [
      'unobase.yaml: environments.production.auth.passkey: unknown setting (auth: mode, secret, cookie-secure, rate-limit, password-login, require-verified-email, email-login, passkeys, two-factor, login-server, external, providers)',
      'unobase.yaml: environments.production.auth.passkeys: a section (enabled, rp-id, rp-name), not a value',
      'unobase.yaml: environments.production.storage.s3: a section (endpoint, region, bucket, public-bucket, access-key, secret-key, path-style, create-bucket), not a value',
      'unobase.yaml: environments.production.apps.web.url: one value, not a list',
      'unobase.yaml: environments.production.apps.web.prot: unknown setting (apps.web: type, url, main, config-dir, auth-client-id, port, max-body-size-kb, function-timeout-seconds, client-address-header, email)',
      "unobase.yaml: environments.production.apps.Dashboard: an app's name has lowercase letters, digits and dashes",
      'unobase.yaml: environments.production.apps.api: a section (type, url, main, config-dir, auth-client-id, port, max-body-size-kb, function-timeout-seconds, client-address-header, email), not a value',
      'unobase.yaml: environments.shared: an environment is named like its db/seeds/<name>/ folder (not shared)',
    ],
  );
  // A list where one is expected may be written as one value too.
  assert.equal(
    environmentSettings(project(`${base}environments:\n  qa:\n    storage:\n      allowed-types: image/*`), 'qa', {})[
      'storage.allowed-types'
    ],
    'image/*',
  );
});

test("an environment cannot replace or clear an app's email, even with dotted keys", () => {
  const key = 'apps.web.email.built-in.password-reset.html-file';
  const shared = { project: 'shop', [key]: 'emails/reset.html' };
  for (const value of ['emails/other.html', '']) {
    const inline = { [key]: value };
    const file = { apps: { web: { email: { 'built-in': { 'password-reset': { 'html-file': value } } } } } };
    const errors = problems(() =>
      checkProjectFile({ ...shared, environments: { local: inline } }, 'unobase.yaml', [{ file: 'unobase-staging.yml', data: file }]),
    );
    assert.deepEqual(errors.map((error) => error.split(': the same in every environment')[0]), [
      `unobase.yaml: environments.local.${key}`,
      `unobase-staging.yml: ${key}`,
    ]);
  }
});

test("unobase.yaml: the app's settings, every environment's; an environment's file changes what differs", () => {
  const files = (...list: [string, string][]) =>
    checkProjectFile(
      parseProjectText(
        [
          'project: shop',
          'apps:',
          '  web:',
          '    type: frontend',
          '    url: https://shop.example.com',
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
      'apps:',
      '  web:',
      '    url: http://localhost:10300',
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
    environmentSettings(shop, 'production', { SHOP_DB_HOST: 'db.example.com', SHOP_SMTP_USERNAME: 'u' }),
    {
      'apps.web.type': 'frontend',
      'apps.web.url': 'https://shop.example.com',
      'db.host': 'db.example.com',
      'db.name': 'shop',
      'db.pool-size': '10',
      'email.smtp.host': 'smtp.example.com',
      'email.smtp.username': 'u',
    },
  );
  assert.equal(environmentPlace(shop, 'production'), 'unobase.yaml');
  assert.deepEqual(placeholders(shop, 'production'), [{ name: 'SHOP_DB_HOST' }, { name: 'SHOP_SMTP_USERNAME' }]);
  // local: the app's, then its file's on top, key by key; a key written empty is unset.
  assert.deepEqual(environmentSettings(shop, 'local', {}), {
    'apps.web.type': 'frontend',
    'apps.web.url': 'http://localhost:10300',
    'db.host': 'localhost',
    'db.name': 'shop',
    'db.pool-size': '10',
    'email.smtp.host': 'localhost',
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
    ['unobase-production.yaml', ['apps:', '  web:', '    url: https://shop.example.com', 'db:', '  name: shop'].join('\n')],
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
  assert.deepEqual(environmentSettings(shop, 'production', {}), {
    'apps.web.url': 'https://shop.example.com',
    'db.name': 'shop',
  });
  const found = problems(() =>
    files(
      ['unobase-local.yaml', 'apps:\n  web:\n    url: x'],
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
    'unobase-qa.yaml: must be a map of settings (apps, db, auth…)',
  ]);
  assert.match(found[2]!, /^unobase-staging\.yaml: project: unknown setting \(the sections: default-locale, apps, /);
});

test('what a deployment lacks, as keys', () => {
  const shop = project(`
project: shop
environments:
  production:
    apps:
      web:
        type: frontend
      api:
        type: backend
        url: https://api.shop.example.com
      old:
        url: https://old.shop.example.com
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
  assert.deepEqual(missingSettings(environmentSettings(shop, 'production', null)), [
    'apps.web.url',
    'apps.api.port',
    'apps.api.max-body-size-kb',
    'apps.api.function-timeout-seconds',
    'apps.old.type',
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
    /** A server's volume: an absolute folder, elsewhere. */
    const volume = join(tmpdir(), 'shop-storage');
    // Every value written, in both: the same, but what differs.
    const block = (
      name: string,
      url: string,
      port: number,
      host: string,
      password: string,
      secret: string,
    ) => `  ${name}:
    apps:
      shop:
        type: fullstack
        url: ${url}
        port: ${port}
        max-body-size-kb: 1024
        function-timeout-seconds: 30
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
      rate-limit:
        enabled: true
        login: 10
        signup: 5
        authorize: 30
        token: 20
        userinfo: 60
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
        .join('\n')
        // An absolute folder, as a server's volume: as written.
        .replace('path: data/storage', `path: ${volume.replaceAll('\\', '/')}`),
    );
    // The backend never reads unobase.yaml: the CLI writes it a config.yaml.
    const settings = (env: Record<string, string>) => environmentSettings(readProjectFile(file), env['UB_ENV'] || 'local', env);
    const local = settings({});
    assert.equal(local['apps.shop.port'], '10301');
    assert.equal(local['db.port'], '10302');
    assert.equal(local['db.name'], 'shop');
    assert.equal(local['auth.two-factor.enabled'], 'true');

    const env = {
      UB_ENV: 'staging',
      SHOP_DB_PASSWORD: 'secret',
      SHOP_AUTH_SECRET: 'a-staging-secret-of-at-least-32-characters',
      UB_SERVER_PORT: '9100',
    };
    const deployed = settings(env);
    assert.equal(deployed['apps.shop.port'], '9000', "a setting's variable is not read");
    assert.deepEqual(runtimeVariables({ ...env, UB_DEV_MODE: 'true', UB_DB_HOST: 'x' }), {
      UB_ENV: 'staging',
      UB_DEV_MODE: 'true',
    });
    assert.equal(deployed['db.host'], 'db.example.com');
    assert.equal(deployed['storage.local.path'], volume.replaceAll('\\', '/'));
    assert.equal(deployed['db.app-password'], 'secret');
    assert.equal(deployed['auth.two-factor.enabled'], undefined, "local's settings are local's only");
    assert.deepEqual(
      problems(() => settings({ UB_ENV: 'staging' })),
      [
        'db.app-password: ${SHOP_DB_PASSWORD} is not set (unobase-staging.yaml)',
        'auth.secret: ${SHOP_AUTH_SECRET} is not set (unobase-staging.yaml)',
      ],
    );
    // Both places: one only.
    writeFileSync(join(dir, 'unobase', 'unobase-local.yml'), 'apps:\n  shop:\n    url: http://localhost:10300\n');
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
  // An app: the same settings whatever its name.
  const apps = block['properties'].apps;
  assert.deepEqual(apps.properties, {});
  assert.ok(new RegExp(apps.propertyNames.pattern).test('dashboard'));
  const own = 'type, url, main, config-dir, auth-client-id, port, max-body-size-kb, function-timeout-seconds, client-address-header'.split(', ');
  assert.deepEqual(Object.keys(apps.additionalProperties.properties), own);
  // The emails: the same in every environment, so in unobase.yaml only.
  const shared = schema.properties as unknown as Record<string, any>;
  assert.deepEqual(Object.keys(shared['apps'].additionalProperties.properties), [...own, 'email']);
  assert.deepEqual([shared['email'], block['properties'].email].map((email) => Object.keys(email.properties)), [['from', 'smtp', 'built-in', 'custom'], ['from', 'smtp']]);
  assert.equal(apps.additionalProperties.additionalProperties, false);
  assert.equal(block['properties'].db.properties.ssl.default, undefined, 'no value in the code');
  // The local services: in local only.
  assert.equal(block['properties'].services, undefined);
  const local = (schema.properties.environments as unknown as { properties: { local: Record<string, any> } }).properties
    .local;
  assert.deepEqual(Object.keys(local['properties'].services.properties), [
    's3-console',
    'mailpit',
    'mailpit-smtp',
    'keycloak',
  ]);
});

test('db.ssl and db.pool-size; storage.s3.path-style', () => {
  const required = TEST_SETTINGS;
  const config = loadConfig({
    ...required,
    'db.ssl': 'require',
    'db.pool-size': '25',
    'storage.s3.path-style': 'false',
  });
  assert.equal(config.db.ssl, 'require');
  assert.equal(config.db.poolMax, 25);
  assert.equal(config.storage.s3.pathStyle, false);
  assert.deepEqual(
    problems(() => loadConfig({ ...required, 'db.ssl': 'on', 'db.pool-size': '0' })),
    [
      'db.ssl must be one of disable, require, verify-full, got: on',
      'db.pool-size must be a number of connections (1 to 1000), got: 0',
    ],
  );
});

test('content.yaml, beside config.yaml: the emails and the translations, which unobase build writes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ub-content-yaml-'));
  try {
    const [config, content] = [join(dir, 'config.yaml'), join(dir, 'content.yaml')];
    writeFileSync(config, 'port: 3000\ncontent-file: content.yaml\n');
    // Not silently the emails Unobase has by default.
    assert.deepEqual(problems(() => fileSettings(config, {})), [`${content}: not there, your emails and translations: npx unobase build in the Unobase folder writes it`]);
    writeFileSync(
      content,
      'email:\n  custom:\n    order:\n      subject: ${SUBJECT}\n      text: |\n        Hello\n        {{ order }}\ntranslations:\n  en:\n    home:\n      title: ${AS_WRITTEN}\n',
    );
    assert.deepEqual(fileSettings(config, { SUBJECT: 'Order' }), {
      port: '3000',
      'email.custom.order.subject': 'Order',
      'email.custom.order.text': 'Hello\n{{ order }}\n',
      translations: '{"en":{"home":{"title":"${AS_WRITTEN}"}}}',
    });
    assert.deepEqual(problems(() => fileSettings(config, {})), [`email.custom.order.subject: \${SUBJECT} is not set (${content})`]);
    // Each in its file.
    writeFileSync(content, 'port: 3000\nemail:\n  from: a@example.com\n');
    assert.deepEqual(problems(() => fileSettings(config, {})), [
      `${content}: port: unknown setting (the emails: frontends, email)`,
      `${content}: email.from: unknown setting (email: built-in, custom)`,
    ]);
    writeFileSync(config, 'email:\n  custom:\n    order:\n      subject: Order\n');
    assert.deepEqual(problems(() => fileSettings(config, {})), [`${config}: email.custom: unknown setting (email: from, smtp)`]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("config.yaml, the backend's own file (unobase backend-config): one environment's settings, its ${…} from the variables", () => {
  const dir = mkdtempSync(join(tmpdir(), 'ub-config-yaml-'));
  try {
    const file = join(dir, 'backend', 'config.yaml');
    mkdirSync(join(dir, 'backend'));
    writeFileSync(
      file,
      [
        'url: https://api.shop.example.com',
        'port: ${PORT:3000}',
        'frontends:',
        '  web:',
        '    url: ${SHOP_URL:https://shop.example.com}',
        '  dashboard:',
        '    url: https://admin.shop.example.com',
        'auth:',
        '  secret: ${SHOP_AUTH_SECRET}',
        'storage:',
        '  type: local',
        '  local:',
        '    path: ../unobase/data/storage',
      ].join('\n'),
    );
    const variables = fileSettings(file, { SHOP_AUTH_SECRET: 'a-secret' });
    assert.equal(variables['url'], 'https://api.shop.example.com');
    assert.equal(variables['port'], '3000');
    assert.deepEqual([variables['frontends.web.url'], variables['frontends.dashboard.url']], ['https://shop.example.com', 'https://admin.shop.example.com']);
    assert.equal(variables['auth.secret'], 'a-secret');
    // A relative folder counts from the file's folder: the one unobase.yaml's means.
    assert.equal(variables['storage.local.path'], join(dir, 'unobase', 'data', 'storage'));
    // No db/ folder: the backend doesn't check the database against the SQL files (unobase migrate keeps it current).
    assert.equal(variables['db.location'], undefined);
    // A missing variable is named; unobase.yaml's own keys aren't settings here.
    assert.match(problems(() => fileSettings(file, {}))[0]!, /auth\.secret: \$\{SHOP_AUTH_SECRET\} is not set \(.*config\.yaml\)/);
    // Nor its apps: the backend is one of them, its settings at the top, whatever its name.
    const own = `url, port, max-body-size-kb, function-timeout-seconds, client-address-header, main-frontend, frontends, ${SECTIONS.replace('apps, ', '')}`;
    writeFileSync(file, 'project: shop\napps:\n  api:\n    port: 1\n');
    assert.deepEqual(problems(() => fileSettings(file, {})), [
      `${file}: project: unknown setting (the settings: ${own})`,
      `${file}: apps: unknown setting (the settings: ${own})`,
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
    writeFileSync(join(dir, 'backend', 'config.yml'), 'port: 9000\n');
    assert.equal(fileSettings(join(dir, 'backend', 'config.yml'), {})['port'], '9000');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
