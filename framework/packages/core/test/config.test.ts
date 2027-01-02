import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

import { TEST_SETTINGS } from '@unobase/testing/settings';

import { createUnobase } from '../../core/src/backend.ts';
import { ConfigError, devModeWarning, loadConfig } from '../../core/src/config.ts';

const REQUIRED = TEST_SETTINGS;

test('every value from the settings: none in the code', () => {
  const config = loadConfig(REQUIRED);
  assert.equal(config.devMode, false);
  assert.equal(config.environment, 'local');
  assert.equal(config.port, 3000);
  assert.equal(config.maxBodySizeKb, 1024);
  assert.equal(config.functionTimeoutSeconds, 30);
  assert.deepEqual(config.db, {
    host: 'localhost',
    port: 5432,
    name: 'demo',
    user: 'demo_app',
    password: 'secret',
    location: '',
    poolMax: 10,
    ssl: 'disable',
  });
  assert.deepEqual(config.auth, {
    mode: 'default',
    external: null,
    loginServer: false,
    rateLimit: { enabled: false, login: 0, signup: 0, authorize: 0, token: 0, userinfo: 0 },
    secret: 'a-test-secret-of-at-least-32-characters',
    cookieName: 'unobase_session',
    sessionDays: 30,
    cookieSecure: true,
    requireVerifiedEmail: false,
    passwordLogin: true,
    emailLogin: false,
    emailLoginSignup: false,
    passkeys: null,
    twoFactor: null,
    providers: {},
  });
  assert.deepEqual(config.warnings, []);
  assert.equal(config.backendUrl, config.appUrl);
  assert.equal(config.appUrl, 'https://app.example.com');
  assert.equal(config.storage.type, 'local');
  assert.equal(config.storage.local.path, resolve('data/storage'));
  assert.equal(config.storage.s3.region, '', 's3 unused: not required');
});

test("loadConfig: its variables over its defaults (the backend's: UB_ENV and UB_DEV_MODE); empty counts as unset", () => {
  const config = loadConfig(
    { ...REQUIRED, port: '10101', 'db.port': '', UB_ENV: 'staging' },
    { port: '9999', 'db.port': '10102', 'db.location': '../db' },
  );
  assert.equal(config.port, 10101);
  assert.equal(config.db.port, 10102);
  assert.equal(config.environment, 'staging');
  assert.equal(config.db.location, resolve('../db'));
});

test("db/ not given (config.yaml): no location, so neither the seeds folder nor the database is checked", () => {
  assert.equal(loadConfig(REQUIRED).db.location, '');
  // A project's own environment can't be checked for its seeds folder either: accepted.
  assert.equal(loadConfig({ ...REQUIRED, UB_ENV: 'qa-eu' }).environment, 'qa-eu');
});

test('dev mode: true or false; the session cookie as written, dev mode or not', () => {
  assert.equal(loadConfig({ ...REQUIRED, UB_DEV_MODE: 'true' }).devMode, true);
  assert.equal(loadConfig({ ...REQUIRED, UB_DEV_MODE: 'false' }).devMode, false);
  assert.equal(loadConfig({ ...REQUIRED, UB_DEV_MODE: 'true' }).auth.cookieSecure, true);
  assert.equal(loadConfig({ ...REQUIRED, 'auth.cookie-secure': 'false' }).auth.cookieSecure, false);
});

test('dev mode outside the local environment (debugging): allowed, with a warning at startup', () => {
  const staging = loadConfig({ ...REQUIRED, UB_ENV: 'staging', UB_DEV_MODE: 'true' });
  assert.equal(staging.devMode, true, 'allowed: how to debug there');
  assert.equal(
    devModeWarning(staging),
    'dev mode is on in staging: error details and the API docs are public. Turn it off when you are done ' +
      '(UB_DEV_MODE=false).',
  );
  assert.equal(devModeWarning(loadConfig({ ...REQUIRED, UB_DEV_MODE: 'true' })), null, 'local');
  assert.equal(devModeWarning(loadConfig({ ...REQUIRED, UB_ENV: 'staging' })), null, 'off');
});

test('only true or false for dev mode, and environments with seeds, are accepted', () => {
  for (const environment of ['local', 'staging', 'production']) {
    assert.equal(loadConfig({ ...REQUIRED, UB_ENV: environment }).environment, environment);
  }
  assert.throws(
    () => loadConfig({ ...REQUIRED, 'db.location': 'db', UB_DEV_MODE: 'dev', UB_ENV: 'prod' }),
    (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [
        'UB_DEV_MODE must be true or false, got: dev',
        'UB_ENV: no seeds folder for the environment "prod" (' +
          join(resolve('db'), 'seeds', 'prod') +
          '); create it, or use local, staging or production',
      ]);
      return true;
    },
  );
});

test("a project's own environment: any lowercase name with a db/seeds/<name> folder", () => {
  const db = mkdtempSync(join(tmpdir(), 'ub-env-'));
  try {
    mkdirSync(join(db, 'seeds', 'qa-eu'), { recursive: true });
    assert.equal(loadConfig({ ...REQUIRED, 'db.location': db, UB_ENV: 'qa-eu' }).environment, 'qa-eu');
    // Treated like staging or production, not local: turning the login limit off warns.
    const qa = loadConfig({ ...REQUIRED, 'db.location': db, UB_ENV: 'qa-eu', 'auth.rate-limit.enabled': 'false' });
    assert.ok(qa.warnings.some((w) => w.startsWith('auth.rate-limit.enabled false')));
    for (const name of ['Prod', 'qa_eu', '../x', 'shared']) {
      assert.throws(
        () => loadConfig({ ...REQUIRED, 'db.location': db, UB_ENV: name }),
        (e: unknown) =>
          e instanceof ConfigError &&
          e.problems[0] ===
            `UB_ENV must be local, staging, production or the project's own (lowercase letters, digits and dashes), got: ${name}`,
      );
    }
  } finally {
    rmSync(db, { recursive: true, force: true });
  }
});

test('background jobs: concurrency, time limit and retention, with their limits', () => {
  assert.deepEqual(loadConfig(REQUIRED).jobs, { concurrency: 2, timeoutSeconds: 900, retentionDays: 7 });
  assert.deepEqual(loadConfig({ ...REQUIRED, 'jobs.concurrency': '0', 'jobs.timeout-seconds': '3600', 'jobs.retention-days': '30' }).jobs, {
    concurrency: 0,
    timeoutSeconds: 3600,
    retentionDays: 30,
  });
  assert.throws(
    () => loadConfig({ ...REQUIRED, 'jobs.concurrency': '-1', 'jobs.timeout-seconds': '0', 'jobs.retention-days': '0' }),
    (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [
        'jobs.concurrency must be a number of jobs (0 to 100), got: -1',
        'jobs.timeout-seconds must be a number of seconds (1 to 86400), got: 0',
        'jobs.retention-days must be a number of days (1 to 3650), got: 0',
      ]);
      return true;
    },
  );
});

test('email: logged without an SMTP server; with one, a sender is required', () => {
  const NO_TEMPLATES = { builtIn: {}, apps: {}, custom: {} };
  // No server: none of its settings is used, nor required.
  assert.deepEqual(loadConfig(REQUIRED).email, {
    ...NO_TEMPLATES,
    from: '',
    smtp: { host: '', port: 0, username: '', password: '', security: '' },
  });
  assert.throws(
    () => loadConfig({ ...REQUIRED, 'email.smtp.host': 'smtp.example.com' }),
    (e: unknown) =>
      e instanceof ConfigError &&
      e.problems.join(' | ') ===
        [
          'email.smtp.security is required',
          'email.from is required',
          'email.smtp.port is required',
        ].join(' | '),
  );
  const smtp = {
    ...REQUIRED,
    'email.smtp.host': 'smtp.example.com',
    'email.smtp.port': '465',
    'email.smtp.username': 'me',
    'email.smtp.password': 'pw',
    'email.smtp.security': 'tls',
    'email.from': 'App <no-reply@example.com>',
  };
  assert.deepEqual(loadConfig(smtp).email, {
    ...NO_TEMPLATES,
    from: 'App <no-reply@example.com>',
    smtp: { host: 'smtp.example.com', port: 465, username: 'me', password: 'pw', security: 'tls' },
  });
  assert.throws(
    () => loadConfig({ ...smtp, 'email.from': '', 'email.smtp.security': 'ssl' }),
    (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [
        'email.smtp.security must be one of starttls, tls, none, got: ssl',
        'email.from is required',
      ]);
      return true;
    },
  );
});

test('email: security none with a login only on this machine: elsewhere it sends the password unencrypted', () => {
  const server = (host: string, security: string, username = 'me') =>
    loadConfig({
      ...REQUIRED,
      'email.smtp.host': host,
      'email.smtp.port': '587',
      'email.smtp.username': username,
      'email.smtp.password': 'pw',
      'email.smtp.security': security,
      'email.from': 'App <no-reply@example.com>',
    });
  assert.throws(
    () => server('smtp-relay.brevo.com', 'none'),
    (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [
        'email.smtp.security none sends email.smtp.password unencrypted to smtp-relay.brevo.com: starttls or tls',
      ]);
      return true;
    },
  );
  // On this machine (Mailpit), and without a login: none is fine.
  for (const host of ['localhost', '127.0.0.1', '::1', '[::1]']) assert.equal(server(host, 'none').email.smtp.host, host);
  assert.equal(server('smtp.example.com', 'none', '').email.smtp.security, 'none');
  assert.equal(server('smtp.example.com', 'starttls').email.smtp.security, 'starttls');
});

test('function-timeout-seconds: from 1 second to an hour', () => {
  assert.equal(loadConfig({ ...REQUIRED, 'function-timeout-seconds': '3600' }).functionTimeoutSeconds, 3600);
  for (const value of ['0', '3601', '1.5', '30s']) {
    assert.throws(
      () => loadConfig({ ...REQUIRED, 'function-timeout-seconds': value }),
      new RegExp(`  - function-timeout-seconds must be a number of seconds \\(1 to 3600\\), got: ${value}`),
    );
  }
});

test('max-body-size-kb: from 1 KB to 100 MB', () => {
  assert.equal(loadConfig({ ...REQUIRED, 'max-body-size-kb': '102400' }).maxBodySizeKb, 102400);
  for (const value of ['0', '102401', '1.5', '1mb']) {
    assert.throws(
      () => loadConfig({ ...REQUIRED, 'max-body-size-kb': value }),
      new RegExp(`  - max-body-size-kb must be a number of KB \\(1 to 102400\\), got: ${value}`),
    );
  }
});

test('storage: upload limits, and the public bucket', () => {
  const written = loadConfig(REQUIRED).storage;
  assert.equal(written.publicUrl, REQUIRED['url'] + '/api/storage/public');
  assert.equal(loadConfig({ ...REQUIRED, 'storage.public-url': 'https://cdn.example.com/files/' }).storage.publicUrl,
    'https://cdn.example.com/files');
  assert.throws(() => loadConfig({ ...REQUIRED, 'storage.public-url': 'not-a-url' }), /storage\.public-url/);
  assert.equal(written.maxFileSizeMb, 10);
  assert.deepEqual(written.allowedTypes, [], 'not written: any');
  const set = loadConfig({
    ...REQUIRED,
    'storage.max-file-size-mb': '50',
    'storage.allowed-types': ' Image/* ,application/pdf,, ',
  }).storage;
  assert.equal(set.maxFileSizeMb, 50);
  assert.deepEqual(set.allowedTypes, ['image/*', 'application/pdf']);

  const s3 = {
    ...REQUIRED,
    'storage.type': 's3',
    'storage.s3.region': 'auto',
    'storage.s3.bucket': 'files',
    'storage.s3.public-bucket': 'files-public',
    'storage.s3.access-key': 'a',
    'storage.s3.secret-key': 'b',
    'storage.s3.path-style': 'true',
  };
  assert.equal(loadConfig(s3).storage.s3.publicBucket, 'files-public');
  assert.equal(loadConfig({ ...s3, 'storage.s3.public-bucket': 'avatars' }).storage.s3.publicBucket, 'avatars');
  assert.throws(() => loadConfig({ ...s3, 'storage.s3.public-bucket': 'files' }), /storage\.s3\.public-bucket.*storage\.s3\.bucket/s);

  assert.throws(
    () => loadConfig({ ...REQUIRED, 'storage.max-file-size-mb': '0', 'storage.allowed-types': 'image,*/*,.pdf' }),
    (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [
        'storage.allowed-types: "image" is not a content type (type/subtype or type/*)',
        'storage.allowed-types: "*/*" is not a content type (type/subtype or type/*)',
        'storage.allowed-types: ".pdf" is not a content type (type/subtype or type/*)',
        'storage.max-file-size-mb must be a number of MB (1 to 1024), got: 0',
      ]);
      return true;
    },
  );
});

test('allowed content types: exact, type/*, parameters ignored, any when empty', async () => {
  const { isAllowedType } = await import('../../storage/src/routes.ts');
  assert.equal(isAllowedType('text/plain', []), true);
  assert.equal(isAllowedType('application/pdf', ['Application/PDF']), true);
  assert.equal(isAllowedType('image/png', ['Image/*']), true);
  assert.equal(isAllowedType('imagex/png', ['Image/*']), false);
  assert.equal(isAllowedType('image/png', ['image/*']), true);
  assert.equal(isAllowedType('IMAGE/PNG; q=1', ['image/png']), true);
  assert.equal(isAllowedType('application/pdf', ['image/*', 'application/pdf']), true);
  assert.equal(isAllowedType('imagex/png', ['image/*']), false);
  assert.equal(isAllowedType('application/pdfx', ['application/pdf']), false);
  assert.equal(isAllowedType('application/octet-stream', ['image/*']), false);
});

test('bucket and deployment rules accept the same media ranges', async () => {
  const { storage } = await import('../../storage/src/index.ts');
  for (const type of ['Application/Vnd.Example!Data', 'Image/*']) {
    assert.doesNotThrow(() => loadConfig({ ...REQUIRED, 'storage.allowed-types': type }));
    assert.doesNotThrow(() => storage({ buckets: { uploads: { allowedTypes: [type] } } }));
  }
  assert.throws(() => storage({ buckets: { uploads: { allowedTypes: ['image/.png'] } } }), /expected content types/);
});

test('the auth secret: at least 32 characters', () => {
  assert.throws(
    () => loadConfig({ ...REQUIRED, 'auth.secret': 'short' }),
    /auth\.secret must have at least 32 characters/,
  );
});

test('every problem is listed at once: each value not given, named (the code has none)', () => {
  assert.throws(
    () => loadConfig({ 'db.port': 'abc', 'auth.cookie-secure': 'yes', 'storage.type': 'ftp' }),
    (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [
        'storage.type must be local or s3, got: ftp',
        'url is required (apps.<name>.url in unobase.yaml)',
        'auth.mode is required',
        'auth.password-login is required',
        'auth.secret is required',
        'auth.rate-limit.enabled is required',
        'db.ssl is required',
        'port is required (apps.<name>.port in unobase.yaml)',
        'max-body-size-kb is required (apps.<name>.max-body-size-kb in unobase.yaml)',
        'function-timeout-seconds is required (apps.<name>.function-timeout-seconds in unobase.yaml)',
        'db.host is required',
        'db.port must be a port number, got: abc',
        'db.name is required',
        'db.app-user is required',
        'db.app-password is required',
        'db.pool-size is required',
        'auth.cookie-secure must be true or false, got: yes',
        'realtime.retention-hours is required',
        'jobs.concurrency is required',
        'jobs.timeout-seconds is required',
        'jobs.retention-days is required',
        'storage.max-file-size-mb is required',
      ]);
      return true;
    },
  );
});

test('s3 storage requires its bucket and keys', () => {
  assert.throws(
    () => loadConfig({ ...REQUIRED, 'storage.type': 's3' }),
    (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [
        'storage.s3.bucket is required',
        'storage.s3.public-bucket is required',
        'storage.s3.region is required',
        'storage.s3.access-key is required',
        'storage.s3.secret-key is required',
        'storage.s3.path-style is required',
      ]);
      return true;
    },
  );
  const config = loadConfig({
    ...REQUIRED,
    'storage.type': 's3',
    'storage.s3.endpoint': 'http://rustfs:9000',
    'storage.s3.region': 'us-east-1',
    'storage.s3.bucket': 'demo',
    'storage.s3.public-bucket': 'demo-public',
    'storage.s3.access-key': 'key',
    'storage.s3.secret-key': 'secret',
    'storage.s3.path-style': 'true',
    'storage.s3.create-bucket': 'true',
  });
  assert.equal(config.storage.type, 's3');
  assert.equal(config.storage.s3.endpoint, 'http://rustfs:9000');
  assert.equal(config.storage.s3.createBucket, true);
});

test('the app URL, for the links in emails: http(s), no trailing slash; verified emails optional', () => {
  for (const url of ['http://localhost:10100', 'https://app.example.com', 'https://example.com/app']) {
    assert.equal(loadConfig({ ...REQUIRED, 'frontends.web.url': url }).appUrl, url);
  }
  for (const url of ['https://app.example.com/', 'app.example.com', 'ftp://x.com', 'https://x.com?a=1']) {
    assert.throws(
      () => loadConfig({ ...REQUIRED, 'frontends.web.url': url }),
      (e: unknown) => {
        assert.ok(e instanceof ConfigError);
        assert.deepEqual(e.problems, [
          `frontends.web.url must be an http(s) URL without a trailing slash, e.g. https://app.example.com, got: ${url} (apps.web.url in unobase.yaml)`,
        ]);
        return true;
      },
    );
  }
  assert.equal(loadConfig({ ...REQUIRED, 'auth.require-verified-email': 'true' }).auth.requireVerifiedEmail, true);
});

test('login providers: on when their settings are set, all of them required; password login can be turned off', () => {
  const pem = (type: 'ec' | 'rsa') =>
    (type === 'ec' ? generateKeyPairSync('ec', { namedCurve: 'P-256' }) : generateKeyPairSync('rsa', { modulusLength: 2048 }))
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString();
  const appleKey = pem('ec');
  const config = loadConfig({
    ...REQUIRED,
    url: 'https://api.example.com',
    'auth.providers.google.client-id': 'g-id',
    'auth.providers.google.client-secret': 'g-secret',
    'auth.providers.microsoft.client-id': 'm-id',
    'auth.providers.microsoft.client-secret': 'm-secret',
    'auth.providers.microsoft.tenant': 'common',
    'auth.providers.apple.client-id': 'com.example.web',
    'auth.providers.apple.team-id': 'TEAM',
    'auth.providers.apple.key-id': 'KEY',
    // As in a .env file: on one line.
    'auth.providers.apple.private-key': appleKey.replaceAll('\n', '\\n'),
    'auth.providers.apple.bundle-id': 'com.example.app',
    'auth.providers.oidc.issuer': 'https://sso.example.com/realms/app',
    'auth.providers.oidc.client-id': 'o-id',
    'auth.providers.oidc.client-secret': 'o-secret',
    'auth.providers.oidc.name': 'Single sign-on',
    'auth.password-login': 'false',
  });
  assert.equal(config.backendUrl, 'https://api.example.com');
  assert.equal(config.auth.passwordLogin, false);
  assert.deepEqual(config.auth.providers, {
    google: { clientId: 'g-id', clientSecret: 'g-secret' },
    microsoft: { clientId: 'm-id', clientSecret: 'm-secret', tenant: 'common' },
    apple: { clientId: 'com.example.web', teamId: 'TEAM', keyId: 'KEY', privateKey: appleKey, bundleId: 'com.example.app' },
    oidc: {
      issuer: 'https://sso.example.com/realms/app',
      clientId: 'o-id',
      clientSecret: 'o-secret',
      name: 'Single sign-on',
    },
  });

  assert.throws(
    () =>
      loadConfig({
        ...REQUIRED,
        url: 'https://api.example.com/',
        'auth.providers.github.client-id': 'id',
        'auth.providers.oidc.issuer': 'https://sso.example.com/',
      }),
    (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [
        'url must be an http(s) URL without a trailing slash, e.g. https://app.example.com, got: https://api.example.com/ (apps.<name>.url in unobase.yaml)',
        'auth.providers.github.client-secret is required',
        'auth.providers.oidc.client-id is required',
        'auth.providers.oidc.client-secret is required',
        'auth.providers.oidc.issuer must be an http(s) URL without a trailing slash, got: https://sso.example.com/',
        'auth.providers.oidc.name is required',
      ]);
      return true;
    },
  );
  assert.throws(
    () => loadConfig({ ...REQUIRED, 'auth.password-login': 'false' }),
    (e: unknown) =>
      e instanceof ConfigError &&
      e.problems[0] ===
        'auth.password-login false needs another way to log in: a login provider (https://github.com/gridatek/unobase/blob/main/docs/auth/social-login.md) or ' +
          'auth.email-login.enabled (https://github.com/gridatek/unobase/blob/main/docs/auth/passwordless.md)',
  );
  for (const key of ['not a key', pem('rsa')]) {
    assert.throws(
      () =>
        loadConfig({
          ...REQUIRED,
          'auth.providers.apple.client-id': 'com.example.web',
          'auth.providers.apple.team-id': 'TEAM',
          'auth.providers.apple.key-id': 'KEY',
          'auth.providers.apple.private-key': key,
        }),
      (e: unknown) =>
        e instanceof ConfigError &&
        e.problems.join() === "auth.providers.apple.private-key must be the text of the .p8 file from Apple's console",
    );
  }
  // Email login alone is enough.
  const emailOnly = loadConfig({
    ...REQUIRED,
    'auth.password-login': 'false',
    'auth.email-login.enabled': 'true',
    'auth.email-login.signup': 'false',
  }).auth;
  assert.deepEqual([emailOnly.passwordLogin, emailOnly.emailLogin, emailOnly.emailLoginSignup], [false, true, false]);
});

test('passkeys (docs/auth/passwordless.md): off when not written; the RP ID is the app host or a parent domain', () => {
  assert.equal(loadConfig(REQUIRED).auth.passkeys, null);
  assert.throws(
    () => loadConfig({ ...REQUIRED, 'auth.passkeys.enabled': 'true' }),
    (e: unknown) =>
      e instanceof ConfigError &&
      e.problems.join(' | ') ===
        [
          'auth.passkeys.rp-id is required',
          'auth.passkeys.rp-name is required',
        ].join(' | '),
  );
  const passkeys = { ...REQUIRED, 'auth.passkeys.enabled': 'true', 'auth.passkeys.rp-name': 'App' };
  assert.deepEqual(loadConfig({ ...passkeys, 'auth.passkeys.rp-id': 'app.example.com' }).auth.passkeys, {
    rpId: 'app.example.com',
    rpName: 'App',
    origins: ['https://app.example.com'],
  });
  // A parent domain: the passkeys work on its subdomains, so the frontends under it are accepted, the others not.
  const parent = loadConfig({
    ...REQUIRED,
    'auth.passkeys.enabled': 'true',
    'auth.passkeys.rp-id': 'Example.com',
    'auth.passkeys.rp-name': 'Example',
    'frontends.web.url': 'https://app.example.com',
    'frontends.dashboard.url': 'https://admin.example.com',
    'frontends.kiosk.url': 'https://other.dev',
  }).auth.passkeys;
  assert.deepEqual(parent, {
    rpId: 'example.com',
    rpName: 'Example',
    origins: ['https://app.example.com', 'https://admin.example.com'],
  });
  for (const rpId of ['other.dev', 'pp.example.com', 'x.app.example.com']) {
    assert.throws(
      () => loadConfig({ ...passkeys, 'auth.passkeys.rp-id': rpId }),
      (e: unknown) =>
        e instanceof ConfigError &&
        e.problems[0] ===
          `auth.passkeys.rp-id must be the host of https://app.example.com or a parent domain of it, got: ${rpId}`,
    );
  }
});

test('two-factor (docs/auth/two-factor.md): off when not written; its issuer; the required roles', () => {
  assert.equal(loadConfig(REQUIRED).auth.twoFactor, null);
  assert.throws(
    () => loadConfig({ ...REQUIRED, 'auth.two-factor.enabled': 'true' }),
    (e: unknown) =>
      e instanceof ConfigError && e.problems[0] === 'auth.two-factor.issuer is required',
  );
  assert.deepEqual(
    loadConfig({
      ...REQUIRED,
      'auth.two-factor.enabled': 'true',
      'auth.two-factor.issuer': 'Example',
      'auth.two-factor.required-roles': ' admin, support ,',
    }).auth.twoFactor,
    { issuer: 'Example', requiredRoles: ['admin', 'support'] },
  );
  assert.throws(
    () => loadConfig({ ...REQUIRED, 'auth.two-factor.required-roles': 'admin' }),
    (e: unknown) =>
      e instanceof ConfigError &&
      e.problems[0] ===
        'auth.two-factor.required-roles needs auth.two-factor.enabled',
  );
});

test('external mode (docs/auth/external-auth.md): its settings required; default mode features off, their settings ignored', () => {
  // Without default mode's settings: external mode doesn't read them (a warning names any given).
  const {
    'auth.secret': _secret,
    'auth.cookie-secure': _cookie,
    'auth.rate-limit.enabled': _rate,
    'auth.password-login': _password,
    ...base
  } = REQUIRED;
  const config = loadConfig({
    ...base,
    'auth.mode': 'external',
    'auth.external.issuer': 'https://login.example.com/realms/company',
    'auth.external.audience': 'shop-api',
    'auth.external.client-id': 'shop',
    'auth.external.other-client-ids': 'shop-admin, shop-kiosk',
    'auth.external.roles-claim': 'realm_access.roles',
    'auth.external.scope': 'openid email profile',
    'auth.passkeys.enabled': 'true',
    'auth.email-login.enabled': 'true',
  });
  assert.equal(config.auth.mode, 'external');
  assert.deepEqual(config.auth.external, {
    issuer: 'https://login.example.com/realms/company',
    audience: 'shop-api',
    clientId: 'shop',
    otherClientIds: ['shop-admin', 'shop-kiosk'],
    rolesClaim: 'realm_access.roles',
    scope: 'openid email profile',
  });
  assert.equal(config.auth.passwordLogin, false);
  assert.equal(config.auth.emailLogin, false);
  assert.equal(config.auth.passkeys, null);
  assert.deepEqual(config.warnings, [
    'external mode (https://github.com/gridatek/unobase/blob/main/docs/auth/external-auth.md) ignores auth.email-login.enabled, auth.passkeys.enabled',
  ]);

  assert.throws(
    () => loadConfig({ ...base, 'auth.mode': 'external', 'auth.external.issuer': 'https://login.example.com/' }),
    (e: unknown) =>
      e instanceof ConfigError &&
      e.problems.join(' | ') ===
        [
          'auth.external.issuer must be an http(s) URL without a trailing slash, got: https://login.example.com/',
          'auth.external.audience is required',
          'auth.external.client-id is required',
          'auth.external.scope is required',
        ].join(' | '),
  );
  assert.throws(
    () => loadConfig({ ...REQUIRED, 'auth.mode': 'keycloak' }),
    (e: unknown) =>
      e instanceof ConfigError &&
      e.problems[0] === 'auth.mode must be one of default, external, got: keycloak',
  );
  assert.throws(
    () => loadConfig({ ...REQUIRED, 'auth.external.audience': 'shop-api' }),
    (e: unknown) =>
      e instanceof ConfigError &&
      e.problems[0] === 'auth.external.audience needs auth.mode: external',
  );

  // 'auth.external.scope': spaces tidied, openid required; the login server is default mode's.
  const external = {
    ...base,
    'auth.mode': 'external',
    'auth.external.issuer': 'https://login.example.com/api/auth',
    'auth.external.audience': 'shop-api',
    'auth.external.client-id': 'shop',
  };
  assert.equal(
    loadConfig({ ...external, 'auth.external.scope': ' openid  email profile offline_access ' }).auth.external!.scope,
    'openid email profile offline_access',
  );
  assert.throws(
    () => loadConfig({ ...external, 'auth.external.scope': 'email', 'auth.login-server': 'true' }),
    (e: unknown) =>
      e instanceof ConfigError &&
      e.problems.join(' | ') ===
        [
          'auth.external.scope must include openid, got: email',
          'auth.login-server needs default mode: the login server has its own accounts',
        ].join(' | '),
  );
  assert.equal(loadConfig({ ...REQUIRED, 'auth.login-server': 'true' }).auth.loginServer, true);
});

test('auth.rate-limit: as written, whatever NODE_ENV; each endpoint a minute, written when on; off warns outside local', () => {
  const on = {
    ...REQUIRED,
    'auth.rate-limit.enabled': 'true',
    'auth.rate-limit.login': '10',
    'auth.rate-limit.signup': '5',
    'auth.rate-limit.authorize': '300',
    'auth.rate-limit.token': '100',
    'auth.rate-limit.userinfo': '120',
  };
  assert.deepEqual(loadConfig(on).auth.rateLimit, {
    enabled: true,
    login: 10,
    signup: 5,
    authorize: 300,
    token: 100,
    userinfo: 120,
  });
  assert.equal(loadConfig({ ...on, UB_ENV: 'staging' }).auth.rateLimit.enabled, true);
  // On: each endpoint's limit is written (no value in the code).
  assert.throws(
    () => loadConfig({ ...REQUIRED, 'auth.rate-limit.enabled': 'true' }),
    (e: unknown) =>
      e instanceof ConfigError &&
      ['login', 'signup', 'authorize', 'token', 'userinfo'].every((name) =>
        e.problems.includes(`auth.rate-limit.${name} is required`),
      ),
  );

  // Off: not needed (0, unused).
  const off = loadConfig({ ...REQUIRED, 'auth.rate-limit.enabled': 'false' });
  assert.deepEqual(off.auth.rateLimit, { enabled: false, login: 0, signup: 0, authorize: 0, token: 0, userinfo: 0 });
  assert.ok(!off.warnings.some((w) => w.includes('auth.rate-limit')), 'local: no warning');
  const offStaging = loadConfig({ ...REQUIRED, UB_ENV: 'staging', 'auth.rate-limit.enabled': 'false' });
  assert.equal(offStaging.auth.rateLimit.enabled, false);
  assert.ok(offStaging.warnings.some((w) => w.includes('auth.rate-limit.enabled false')));

  for (const raw of ['0', '1.5', 'many']) {
    assert.throws(
      () => loadConfig({ ...REQUIRED, 'auth.rate-limit.token': raw }),
      (e: unknown) =>
        e instanceof ConfigError &&
        e.problems.includes(`auth.rate-limit.token must be a number of requests a minute (1 to 100000), got: ${raw}`),
    );
  }
});

test("a backend's client-address-header: the header where the proxy in front puts the browser's address", () => {
  assert.equal(loadConfig(REQUIRED).clientAddressHeader, '');
  assert.equal(loadConfig({ ...REQUIRED, 'client-address-header': 'CF-Connecting-IP' }).clientAddressHeader, 'cf-connecting-ip');
  assert.throws(
    () => loadConfig({ ...REQUIRED, 'client-address-header': 'x real ip' }),
    (e: unknown) =>
      e instanceof ConfigError &&
      e.problems.includes('client-address-header must be a header name, e.g. x-real-ip, got: x real ip (apps.<name>.client-address-header in unobase.yaml)'),
  );
});

test("createUnobase's settings: by key, as unobase.yaml writes them; a UB_ name or an unknown key refused", async () => {
  const refused = async (options: Parameters<typeof createUnobase>[0], expected: string[]) =>
    assert.rejects(createUnobase(options), (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, expected);
      return true;
    });
  await refused({ settings: { ...REQUIRED, UB_SERVER_PORT: '9000' } }, ['settings: UB_SERVER_PORT: unknown setting']);
  await refused({ settings: { ...REQUIRED, 'openapi.file': 'openapi.yaml' } }, ['settings: openapi.file: unknown setting']);
  await refused({ settings: { ...REQUIRED, 'server.port': '3000' } }, ['settings: server.port: unknown setting']);
  // UB_ENV and UB_DEV_MODE: the framework's variables, given in code too (tests).
  const backend = await createUnobase({ settings: { ...REQUIRED, UB_ENV: 'staging', UB_DEV_MODE: 'true' } });
  try {
    assert.equal(backend.config.environment, 'staging');
    assert.equal(backend.config.devMode, true);
  } finally {
    await backend.close();
  }
});

test("createUnobase's options: an unknown one is refused; ignored, a backend without its features would start open", async () => {
  const known = 'its options: config, settings, env, features, publicRoutes';
  // `pieces`: the name of `features` before 0.10.
  for (const name of ['feature', 'pieces', 'handleSignals']) {
    await assert.rejects(createUnobase({ settings: REQUIRED, [name]: [] }), (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [`createUnobase: unknown option "${name}" (${known})`]);
      return true;
    });
  }
});

test("createUnobase's publicRoutes: paths of the project's own routes, as they write them", async () => {
  for (const [publicRoutes, problem] of [
    ['/custom/webhook', "publicRoutes: a list of paths, such as ['/api/webhook']"],
    [['custom/webhook'], 'publicRoutes: "custom/webhook": a path starts with /'],
    [['/custom/*'], 'publicRoutes: "/custom/*": write each route, with :name for a part that varies'],
    [['/custom/:id{[0-9]+}'], 'publicRoutes: "/custom/:id{[0-9]+}": write each route, with :name for a part that varies'],
    [['/api/auth/get-session'], 'publicRoutes: "/api/auth/get-session" is a path of the framework'],
    [['/api/storage/files'], 'publicRoutes: "/api/storage/files" is a path of the framework'],
    [['/api/openapi.json'], 'publicRoutes: "/api/openapi.json" is a path of the framework'],
    [['/api/rpc'], 'publicRoutes: "/api/rpc" is a path of the framework'],
  ] as const) {
    await assert.rejects(createUnobase({ settings: REQUIRED, publicRoutes: publicRoutes as unknown as string[] }), (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [problem]);
      return true;
    });
  }
});

/** What loadConfig refuses, with these settings over a valid project's. */
const refused = (settings: Record<string, string>): readonly string[] => {
  try {
    loadConfig({ ...REQUIRED, ...settings });
  } catch (e) {
    if (e instanceof ConfigError) return e.problems;
    throw e;
  }
  return [];
};

test('its own settings and its frontends, by name: main-frontend is the main one, whatever their order', () => {
  const dashboard = { 'frontends.dashboard.url': 'https://admin.example.com' };
  const apart = loadConfig({ ...REQUIRED, url: 'https://api.example.com', port: '4000', ...dashboard });
  assert.deepEqual(apart.frontends, { web: 'https://app.example.com', dashboard: 'https://admin.example.com' });
  assert.deepEqual([apart.backendUrl, apart.port, apart.mainFrontend, apart.appUrl], ['https://api.example.com', 4000, 'web', 'https://app.example.com']);
  const { 'main-frontend': _main, ...unsaid } = REQUIRED;
  assert.equal(loadConfig({ ...dashboard, ...REQUIRED }).appUrl, 'https://app.example.com');
  assert.equal(loadConfig({ ...REQUIRED, ...dashboard, 'main-frontend': 'dashboard' }).appUrl, 'https://admin.example.com');
  // One: it is the main one. Several: it is said, not guessed.
  assert.equal(loadConfig(unsaid).mainFrontend, 'web');
  assert.deepEqual(refused({ ...dashboard, 'main-frontend': '' }), ['main-frontend is required with several frontends: web, dashboard (main: true in its app, in unobase.yaml)']);
  assert.deepEqual(refused({ ...dashboard, 'main-frontend': 'shop' }), ['main-frontend must be one of the frontends (web, dashboard), got: shop (main: true in its app, in unobase.yaml)']);
  // One server for the pages and the API: no other frontend, its own address.
  const { 'frontends.web.url': _web, ...one } = unsaid;
  const both = loadConfig(one);
  assert.deepEqual([both.frontends, both.mainFrontend], [{}, null]);
  assert.deepEqual([both.appUrl, both.backendUrl, both.cors.origins], ['https://app.example.com', 'https://app.example.com', []]);
  const hello = { 'email.custom.hello.overrides': 'ub-verification', 'email.custom.hello.subject': 'Hi', 'email.custom.hello.text': 'Hello' };
  assert.deepEqual(refused({ ...hello, 'frontends.dashboard.emails.ub-verification': 'hello' }), ['frontends.dashboard.url is required (apps.dashboard.url in unobase.yaml)']);
  assert.deepEqual(refused({ 'auth.external.other-client-ids': 'shop-admin' }), ['auth.external.other-client-ids needs auth.mode: external']);
});

test('the email that an app uses is one of the builder\'s: the key of unobase.yaml said', () => {
  const dashboard = { 'frontends.dashboard.url': 'https://admin.example.com', 'frontends.dashboard.emails.ub-verification': 'hello' };
  assert.deepEqual(refused(dashboard), [
    'frontends.dashboard.emails.ub-verification: no "hello" in email.custom (none) (apps.dashboard.emails.ub-verification in unobase.yaml)',
  ]);
});

test('a name that an email or an app gives is checked at startup, where a variable written wrong is still there', () => {
  const email = (name: string, more: object) => ({ [`email.custom.${name}.subject`]: 'Hi', [`email.custom.${name}.text`]: 'Hello', ...more });
  const dashboard = { 'frontends.dashboard.url': 'https://admin.example.com' };
  const hello = email('hello', { 'email.custom.hello.overrides': 'ub-verification' });
  assert.deepEqual(refused({ ...dashboard, ...hello, 'frontends.dashboard.emails.ub-verification': '${HELLO-EMAIL}' }), [
    'frontends.dashboard.emails.ub-verification: no "${HELLO-EMAIL}" in email.custom (hello) (apps.dashboard.emails.ub-verification in unobase.yaml)',
  ]);
  assert.deepEqual(refused(email('hello', { 'email.custom.hello.overrides': '${HELLO-KIND}' })), [
    'email.custom.hello.overrides must be one of ub-verification, ub-password-reset, ub-email-login, ub-account-exists, ub-email-change, got: ${HELLO-KIND}',
  ]);
  assert.deepEqual(refused({ ...dashboard, ...email('order', { 'email.custom.order.app': '${MAIL-APP}' }) }), [
    'email.custom.order.app must be one of the frontends (web, dashboard), got: ${MAIL-APP}',
  ]);
});

test("an email of the builder's opens the main app, or the one it names", () => {
  const order = { 'email.custom.order.subject': 'Order', 'email.custom.order.text': '{{ appUrl }}/orders/{{ order }}' };
  const dashboard = { 'frontends.dashboard.url': 'https://admin.example.com' };
  const named = (app: string) => ({ ...order, 'email.custom.order.app': app });
  const { app, values } = loadConfig({ ...REQUIRED, ...dashboard, ...named('dashboard') }).email.custom['order']!;
  // Its address isn't asked of who sends it.
  assert.deepEqual([app, values], ['dashboard', ['order']]);
  assert.equal(loadConfig({ ...REQUIRED, ...dashboard, ...order }).email.custom['order']!.app, undefined);
  assert.deepEqual(refused({ ...dashboard, ...named('shop') }), ['email.custom.order.app must be one of the frontends (web, dashboard), got: shop']);
  // One server for the pages and the API: it has no name here, so none can be checked. unobase backend-config leaves it out.
  const { 'frontends.web.url': _web, 'main-frontend': _main, ...one } = REQUIRED as Record<string, string>;
  assert.equal(loadConfig({ ...one, ...order }).email.custom['order']!.app, undefined);
  assert.throws(() => loadConfig({ ...one, ...named('web') }), /email\.custom\.order\.app must be one of the frontends \(none\), got: web/);
});

test("without config: the config.yaml one folder above the main script's, where unobase backend-config writes it", () => {
  // A builder's repository (README.md): one package.json at its root, backend/src/main.ts, createUnobase() with no config.
  const app = mkdtempSync(join(tmpdir(), 'ub-app-'));
  try {
    writeFileSync(join(app, 'package.json'), '{ "type": "module" }\n');
    mkdirSync(join(app, 'backend', 'src'), { recursive: true });
    const core = pathToFileURL(resolve(import.meta.dirname, '../src/backend.ts')).href;
    writeFileSync(
      join(app, 'backend', 'src', 'main.ts'),
      `import { createUnobase } from '${core}';\ntry { await createUnobase(); } catch (e) { console.error(String(e)); process.exit(1); }\n`,
    );
    // Started from elsewhere: the working directory doesn't matter, the script's place does.
    const run = (environment = '') =>
      spawnSync(process.execPath, [join(app, 'backend', 'src', 'main.ts')], {
        cwd: tmpdir(),
        encoding: 'utf8',
        env: { ...process.env, UB_ENV: environment },
      });
    const file = join(app, 'backend', 'config.yaml');

    // None written yet: says where it looked, and what writes it.
    const missing = run();
    assert.equal(missing.status, 1);
    assert.ok(missing.stderr.includes(`no config.yaml at ${file}`), missing.stderr);
    assert.match(missing.stderr, /npx unobase backend-config writes it/);
    // On a server: the same file, with its environment's settings.
    const server = run('production').stderr;
    assert.ok(server.includes(`no config.yaml at ${file}`), server);
    assert.match(server, /npx unobase backend-config --env production writes it/);

    // That file is the one read; not the one next to the package.json.
    writeFileSync(join(app, 'config.yaml'), 'other: 1\n');
    writeFileSync(file, 'not-a-setting: 1\n');
    const read = run();
    assert.equal(read.status, 1);
    assert.match(read.stderr, /not-a-setting: unknown setting/);
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});
