import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  addEnvironment,
  checkConfig,
  checkEnvironments,
  type Config,
  environmentSettings,
  missingSettings,
  parseConfig,
  setTopLevel,
  toDotenv,
} from '../src/config.ts';
import { parseEnv } from '../src/project.ts';

const config = (text: string): Config => checkConfig(parseConfig(text), 'unobase.yaml');

test('local: everything worked out from the name and the ports, then settings, then its own', () => {
  const shop = config(`
project: my-shop
ports: 10300

settings:
  UB_AUTH_MODE: external
  UB_AUTH_SCOPE: [openid, email]
  UB_STORAGE_MAX_FILE_SIZE_MB: 20
  UB_AUTH_PASSKEYS: true

environments:
  local:
    settings:
      UB_AUTH_ISSUER: http://localhost:10201/auth
      UB_EMAIL_FROM: My Shop <shop@localhost>
`);
  const local = environmentSettings(shop, 'local');
  assert.equal(local['UB_PROJECT_NAME'], 'my-shop');
  assert.equal(local['UB_ENV'], 'local');
  assert.equal(local['UB_BACKEND_PORT'], '10301');
  assert.equal(local['UB_DB_PORT'], '10302');
  assert.equal(local['UB_DB_NAME'], 'my_shop');
  assert.equal(local['UB_DB_APP_USER'], 'my_shop_app');
  assert.equal(local['UB_DB_MIGRATION_USER'], 'my_shop_owner');
  assert.equal(local['UB_APP_URL'], 'http://localhost:10300');
  assert.equal(local['UB_S3_ENDPOINT'], 'http://localhost:10303');
  assert.equal(local['UB_S3_BUCKET'], 'my-shop');
  assert.equal(local['UB_SMTP_PORT'], '10306');
  assert.equal(local['UB_KEYCLOAK_PORT'], '10307');
  // settings: strings, as the backend reads them; lists comma-separated.
  assert.equal(local['UB_AUTH_MODE'], 'external');
  assert.equal(local['UB_AUTH_SCOPE'], 'openid,email');
  assert.equal(local['UB_STORAGE_MAX_FILE_SIZE_MB'], '20');
  assert.equal(local['UB_AUTH_PASSKEYS'], 'true');
  // local's own win.
  assert.equal(local['UB_AUTH_ISSUER'], 'http://localhost:10201/auth');
  assert.equal(local['UB_EMAIL_FROM'], 'My Shop <shop@localhost>');
});

test('every value as written: no YAML type guessing', () => {
  const shop = config(`
project: shop
ports: 10300
settings:
  UB_A: 08
  UB_B: no
  UB_C: 1.10
  UB_D: 0x1F
  UB_E: ~
  UB_F:
  UB_G: "quoted: with a colon"
`);
  assert.deepEqual(shop.settings, {
    UB_A: '08',
    UB_B: 'no',
    UB_C: '1.10',
    UB_D: '0x1F',
    UB_E: '~',
    UB_F: '',
    UB_G: 'quoted: with a colon',
  });
  // Keys with nothing under them (only comments): empty.
  const bare = config('project: shop\nports: 10300\nsettings:\n  # UB_X: y\nenvironments:\n  local:\n    settings:\n');
  assert.deepEqual([bare.settings, bare.environments], [{}, { local: { settings: {}, secrets: [] } }]);
});

test('another environment: settings and its own only; what it lacks is named', () => {
  const shop = config(`
project: shop
ports: 10300

settings:
  UB_AUTH_MODE: external
  UB_AUTH_CLIENT_ID: shop

environments:
  local:
    settings:
      UB_AUTH_ISSUER: http://localhost:10201/auth

  production:
    secrets: [UB_DB_APP_PASSWORD, UB_DB_MIGRATION_PASSWORD]
    settings:
      UB_APP_URL: https://shop.example.com
      UB_DB_HOST: db.example.com
      UB_DB_NAME: shop
      UB_DB_APP_USER: shop_app
      UB_DB_MIGRATION_USER: shop_owner
`);
  const production = environmentSettings(shop, 'production');
  assert.deepEqual(production, {
    UB_ENV: 'production',
    UB_AUTH_MODE: 'external',
    UB_AUTH_CLIENT_ID: 'shop',
    UB_APP_URL: 'https://shop.example.com',
    UB_DB_HOST: 'db.example.com',
    UB_DB_NAME: 'shop',
    UB_DB_APP_USER: 'shop_app',
    UB_DB_MIGRATION_USER: 'shop_owner',
  });
  // Nothing local leaks in: the login server is still to give, the passwords are secrets.
  assert.deepEqual(missingSettings(shop, 'production'), ['UB_AUTH_ISSUER', 'UB_AUTH_AUDIENCE']);
  assert.throws(() => environmentSettings(shop, 'qa'), /No environment "qa".*\(local, production\)/);
});

test('unobase.yaml is checked: unknown keys, names, ports, secrets in the file', () => {
  const base = 'project: shop\nports: 10300\n';
  assert.throws(() => config(`${base}port: 1`), /unknown key "port"/);
  assert.throws(() => config('project: Shop\nports: 10300'), /project must be/);
  assert.throws(() => config('project: shop\nports: 10350'), /ports must be the first port/);
  assert.throws(() => config('project: shop\nports: ten'), /ports must be the first port/);
  assert.throws(() => config(`${base}settings:\n  ub_env: x`), /"ub_env" is not a setting's name/);
  assert.throws(() => config(`${base}settings:\n  UB_X: { a: 1 }`), /a value or a list of values/);
  assert.throws(() => config(`${base}environments:\n  shared:`), /not shared/);
  assert.throws(() => config(`${base}environments:\n  local:\n    secrets: [UB_X]`), /local has no secrets/);
  assert.throws(
    () =>
      config(`${base}environments:\n  staging:\n    secrets: [UB_AUTH_SECRET]\n    settings:\n      UB_AUTH_SECRET: x`),
    /UB_AUTH_SECRET is a secret, so not in the file/,
  );
  assert.throws(() => config(`${base}api-types:\n  dir: x`), /api-types: unknown key "dir"/);
  assert.throws(() => config('- a list'), /a map of keys/);
  assert.deepEqual(config(`${base}backend: api\napi-types:\n  out: t.ts`).apiTypes, { out: 't.ts' });
});

test('environments and seeds folders: each has the other', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ub-config-'));
  try {
    for (const folder of ['shared', 'local', 'staging']) mkdirSync(join(dir, 'seeds', folder), { recursive: true });
    const base = 'project: shop\nports: 10300\n';
    assert.throws(
      () => checkEnvironments(config(base), dir),
      /seeds\/staging\/ has no environment.*environments\.staging/,
    );
    checkEnvironments(config(`${base}environments:\n  staging:`), dir);
    assert.throws(
      () => checkEnvironments(config(`${base}environments:\n  staging:\n  qa:`), dir),
      /environments\.qa in unobase\.yaml, but no db\/seeds\/qa\/ folder next to it/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('.env: values Node and Docker Compose both read as written', () => {
  const settings = {
    PLAIN: 'shop_app',
    SPACES: 'Shop <no-reply@shop.localhost>',
    EMPTY: '',
    HASH: 'a#b',
    DOLLAR: 'pa$$word',
    QUOTE: "it's",
  };
  const text = toDotenv(settings, ['# header']);
  assert.equal(
    text,
    [
      '# header',
      'PLAIN=shop_app',
      'SPACES=Shop <no-reply@shop.localhost>',
      'EMPTY=',
      "HASH='a#b'",
      "DOLLAR='pa$$word'",
      `QUOTE="it's"`,
      '',
    ].join('\n'),
  );
  assert.deepEqual(parseEnv(text), settings);
});

test('unobase.yaml changed by commands: backend, a new environment, its comments kept', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ub-config-'));
  try {
    const file = join(dir, 'unobase.yaml');
    writeFileSync(file, '# The project.\nproject: shop\nports: 10300\n\n# Its settings.\nsettings:\n  UB_X: "1"\n');
    setTopLevel(dir, 'backend', 'api');
    assert.equal(
      readFileSync(file, 'utf8'),
      '# The project.\nproject: shop\nports: 10300\nbackend: api\n\n# Its settings.\nsettings:\n  UB_X: "1"\n',
    );
    setTopLevel(dir, 'backend', 'api-server');
    assert.match(readFileSync(file, 'utf8'), /\nbackend: api-server\n\n# Its settings\./);
    addEnvironment(dir, 'qa');
    addEnvironment(dir, 'demo');
    const text = readFileSync(file, 'utf8');
    assert.match(text, /^# The project\.\n/);
    assert.match(text, /# Its settings\.\nsettings:\n {2}UB_X: "1"\n/);
    const updated = config(text);
    assert.equal(updated.backend, 'api-server');
    assert.deepEqual(updated.environments, { qa: { settings: {}, secrets: [] }, demo: { settings: {}, secrets: [] } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
