import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkProjectFile } from '@unobase/core/settings';

import { parseProjectText } from '../src/config.ts';
import type { Project } from '../src/project.ts';
import { configReport } from '../src/tasks.ts';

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
  // A personal column forgotten by a mistake in pull would be copied.
  assert.throws(check('project: shop\npull:\n  replaced: {}\n'), /pull: unknown key "replaced" \(replace, empty\)/);
  assert.throws(check('project: shop\npull:\n  replace: [public.customers]\n'), /pull\.replace must be a map of tables/);
  assert.throws(check('project: shop\npull:\n  replace:\n    public.customers: [name]\n'), /pull\.replace\.public\.customers must be a map of columns/);
  assert.throws(check('project: shop\npull:\n  replace:\n    public.customers:\n      name:\n'), /pull\.replace\.public\.customers must be a map of columns, each with the SQL/);
  assert.throws(check('project: shop\npull:\n  empty: public.page_views\n'), /pull\.empty must be a list of tables/);
  assert.doesNotThrow(check('project: shop\npull:\n  replace:\n    public.customers:\n      phone: null\n  empty:\n'));
});
