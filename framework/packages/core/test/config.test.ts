import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { TEST_SETTINGS } from '@unobase/testing/settings';

import { ConfigError, loadConfig } from '../../core/src/config.ts';

const REQUIRED = TEST_SETTINGS;

test('every value from the settings: none in the code', () => {
  const config = loadConfig(REQUIRED);
  assert.equal(config.devMode, false);
  assert.equal(config.environment, 'local');
  assert.equal(config.port, 8080);
  assert.deepEqual(config.db, {
    host: 'localhost',
    port: 5432,
    name: 'demo',
    user: 'demo_app',
    password: 'secret',
    location: resolve('db'),
    poolMax: 10,
    ssl: 'disable',
  });
  assert.deepEqual(config.auth, {
    mode: 'default',
    external: null,
    loginServer: false,
    rateLimit: true,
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

test("environment variables win over the file's settings; empty counts as unset", () => {
  const config = loadConfig(
    { ...REQUIRED, UB_SERVER_PORT: '10101', UB_DB_PORT: '', UB_ENV: 'staging' },
    { UB_SERVER_PORT: '9999', UB_DB_PORT: '10102', UB_DB_LOCATION: '../db' },
  );
  assert.equal(config.port, 10101);
  assert.equal(config.db.port, 10102);
  assert.equal(config.environment, 'staging');
  assert.equal(config.db.location, resolve('../db'));
});

test('dev mode: true or false; the session cookie as written, dev mode or not', () => {
  assert.equal(loadConfig({ ...REQUIRED, UB_DEV_MODE: 'true' }).devMode, true);
  assert.equal(loadConfig({ ...REQUIRED, UB_DEV_MODE: 'false' }).devMode, false);
  assert.equal(loadConfig({ ...REQUIRED, UB_DEV_MODE: 'true' }).auth.cookieSecure, true);
  assert.equal(loadConfig({ ...REQUIRED, UB_AUTH_COOKIE_SECURE: 'false' }).auth.cookieSecure, false);
});

test('only true or false for dev mode, and environments with seeds, are accepted', () => {
  for (const environment of ['local', 'staging', 'production']) {
    assert.equal(loadConfig({ ...REQUIRED, UB_ENV: environment }).environment, environment);
  }
  assert.throws(
    () => loadConfig({ ...REQUIRED, UB_DEV_MODE: 'dev', UB_ENV: 'prod' }),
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
    assert.equal(loadConfig({ ...REQUIRED, UB_DB_LOCATION: db, UB_ENV: 'qa-eu' }).environment, 'qa-eu');
    // Treated like staging or production, not local: turning the login limit off warns.
    const qa = loadConfig({ ...REQUIRED, UB_DB_LOCATION: db, UB_ENV: 'qa-eu', UB_AUTH_RATE_LIMIT: 'false' });
    assert.ok(qa.warnings.some((w) => w.startsWith('auth.rate-limit (UB_AUTH_RATE_LIMIT) false')));
    for (const name of ['Prod', 'qa_eu', '../x', 'shared']) {
      assert.throws(
        () => loadConfig({ ...REQUIRED, UB_DB_LOCATION: db, UB_ENV: name }),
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

test('background jobs: concurrency and retention, with their limits', () => {
  assert.deepEqual(loadConfig(REQUIRED).jobs, { concurrency: 2, retentionDays: 7 });
  assert.deepEqual(loadConfig({ ...REQUIRED, UB_JOBS_CONCURRENCY: '0', UB_JOBS_RETENTION_DAYS: '30' }).jobs, {
    concurrency: 0,
    retentionDays: 30,
  });
  assert.throws(
    () => loadConfig({ ...REQUIRED, UB_JOBS_CONCURRENCY: '-1', UB_JOBS_RETENTION_DAYS: '0' }),
    (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [
        'jobs.concurrency (UB_JOBS_CONCURRENCY) must be a number of jobs (0 to 100), got: -1',
        'jobs.retention-days (UB_JOBS_RETENTION_DAYS) must be a number of days (1 to 3650), got: 0',
      ]);
      return true;
    },
  );
});

test('email: logged without an SMTP server; with one, a sender is required', () => {
  // No server: none of its settings is used, nor required.
  assert.deepEqual(loadConfig(REQUIRED).email, {
    from: '',
    smtp: { host: '', port: 0, username: '', password: '', security: '' },
  });
  assert.throws(
    () => loadConfig({ ...REQUIRED, UB_EMAIL_SMTP_HOST: 'smtp.example.com' }),
    (e: unknown) =>
      e instanceof ConfigError &&
      e.problems.join(' | ') ===
        [
          'email.smtp.security (UB_EMAIL_SMTP_SECURITY) is required',
          'email.from (UB_EMAIL_FROM) is required',
          'email.smtp.port (UB_EMAIL_SMTP_PORT) is required',
        ].join(' | '),
  );
  const smtp = {
    ...REQUIRED,
    UB_EMAIL_SMTP_HOST: 'smtp.example.com',
    UB_EMAIL_SMTP_PORT: '465',
    UB_EMAIL_SMTP_USERNAME: 'me',
    UB_EMAIL_SMTP_PASSWORD: 'pw',
    UB_EMAIL_SMTP_SECURITY: 'tls',
    UB_EMAIL_FROM: 'App <no-reply@example.com>',
  };
  assert.deepEqual(loadConfig(smtp).email, {
    from: 'App <no-reply@example.com>',
    smtp: { host: 'smtp.example.com', port: 465, username: 'me', password: 'pw', security: 'tls' },
  });
  assert.throws(
    () => loadConfig({ ...smtp, UB_EMAIL_FROM: '', UB_EMAIL_SMTP_SECURITY: 'ssl' }),
    (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [
        'email.smtp.security (UB_EMAIL_SMTP_SECURITY) must be one of starttls, tls, none, got: ssl',
        'email.from (UB_EMAIL_FROM) is required',
      ]);
      return true;
    },
  );
});

test('storage: upload limits, and the public bucket', () => {
  const written = loadConfig(REQUIRED).storage;
  assert.equal(written.maxFileSizeMb, 10);
  assert.deepEqual(written.allowedTypes, [], 'not written: any');
  const set = loadConfig({
    ...REQUIRED,
    UB_STORAGE_MAX_FILE_SIZE_MB: '50',
    UB_STORAGE_ALLOWED_TYPES: ' Image/* ,application/pdf,, ',
  }).storage;
  assert.equal(set.maxFileSizeMb, 50);
  assert.deepEqual(set.allowedTypes, ['image/*', 'application/pdf']);

  const s3 = {
    ...REQUIRED,
    UB_STORAGE_TYPE: 's3',
    UB_STORAGE_S3_REGION: 'auto',
    UB_STORAGE_S3_BUCKET: 'files',
    UB_STORAGE_S3_PUBLIC_BUCKET: 'files-public',
    UB_STORAGE_S3_ACCESS_KEY: 'a',
    UB_STORAGE_S3_SECRET_KEY: 'b',
    UB_STORAGE_S3_PATH_STYLE: 'true',
  };
  assert.equal(loadConfig(s3).storage.s3.publicBucket, 'files-public');
  assert.equal(loadConfig({ ...s3, UB_STORAGE_S3_PUBLIC_BUCKET: 'avatars' }).storage.s3.publicBucket, 'avatars');

  assert.throws(
    () => loadConfig({ ...REQUIRED, UB_STORAGE_MAX_FILE_SIZE_MB: '0', UB_STORAGE_ALLOWED_TYPES: 'image,*/*,.pdf' }),
    (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [
        'storage.allowed-types (UB_STORAGE_ALLOWED_TYPES): "image" is not a content type (type/subtype or type/*)',
        'storage.allowed-types (UB_STORAGE_ALLOWED_TYPES): "*/*" is not a content type (type/subtype or type/*)',
        'storage.allowed-types (UB_STORAGE_ALLOWED_TYPES): ".pdf" is not a content type (type/subtype or type/*)',
        'storage.max-file-size-mb (UB_STORAGE_MAX_FILE_SIZE_MB) must be a number of MB (1 to 1024), got: 0',
      ]);
      return true;
    },
  );
});

test('allowed content types: exact, type/*, parameters ignored, any when empty', async () => {
  const { isAllowedType } = await import('../../storage/src/routes.ts');
  assert.equal(isAllowedType('text/plain', []), true);
  assert.equal(isAllowedType('image/png', ['image/*']), true);
  assert.equal(isAllowedType('IMAGE/PNG; q=1', ['image/png']), true);
  assert.equal(isAllowedType('application/pdf', ['image/*', 'application/pdf']), true);
  assert.equal(isAllowedType('imagex/png', ['image/*']), false);
  assert.equal(isAllowedType('application/pdfx', ['application/pdf']), false);
  assert.equal(isAllowedType('application/octet-stream', ['image/*']), false);
});

test('the auth secret: at least 32 characters', () => {
  assert.throws(
    () => loadConfig({ ...REQUIRED, UB_AUTH_SECRET: 'short' }),
    /auth\.secret \(UB_AUTH_SECRET\) must have at least 32 characters/,
  );
});

test('every problem is listed at once: each value not given, named (the code has none)', () => {
  assert.throws(
    () => loadConfig({ UB_DB_PORT: 'abc', UB_AUTH_COOKIE_SECURE: 'yes', UB_STORAGE_TYPE: 'ftp' }),
    (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [
        'storage.type (UB_STORAGE_TYPE) must be local or s3, got: ftp',
        'app-url (UB_APP_URL) is required',
        'backend-url (UB_BACKEND_URL) is required',
        'auth.mode (UB_AUTH_MODE) is required',
        'auth.password-login (UB_AUTH_PASSWORD_LOGIN) is required',
        'auth.secret (UB_AUTH_SECRET) is required',
        'auth.rate-limit (UB_AUTH_RATE_LIMIT) is required',
        'db.ssl (UB_DB_SSL) is required',
        'server.port (UB_SERVER_PORT) is required',
        'db.host (UB_DB_HOST) is required',
        'db.port (UB_DB_PORT) must be a port number, got: abc',
        'db.name (UB_DB_NAME) is required',
        'db.app-user (UB_DB_APP_USER) is required',
        'db.app-password (UB_DB_APP_PASSWORD) is required',
        'db.pool-size (UB_DB_POOL_SIZE) is required',
        'auth.cookie-secure (UB_AUTH_COOKIE_SECURE) must be true or false, got: yes',
        'realtime.retention-hours (UB_REALTIME_RETENTION_HOURS) is required',
        'jobs.concurrency (UB_JOBS_CONCURRENCY) is required',
        'jobs.retention-days (UB_JOBS_RETENTION_DAYS) is required',
        'storage.max-file-size-mb (UB_STORAGE_MAX_FILE_SIZE_MB) is required',
      ]);
      return true;
    },
  );
});

test('s3 storage requires its bucket and keys', () => {
  assert.throws(
    () => loadConfig({ ...REQUIRED, UB_STORAGE_TYPE: 's3' }),
    (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [
        'storage.s3.bucket (UB_STORAGE_S3_BUCKET) is required',
        'storage.s3.region (UB_STORAGE_S3_REGION) is required',
        'storage.s3.public-bucket (UB_STORAGE_S3_PUBLIC_BUCKET) is required',
        'storage.s3.access-key (UB_STORAGE_S3_ACCESS_KEY) is required',
        'storage.s3.secret-key (UB_STORAGE_S3_SECRET_KEY) is required',
        'storage.s3.path-style (UB_STORAGE_S3_PATH_STYLE) is required',
      ]);
      return true;
    },
  );
  const config = loadConfig({
    ...REQUIRED,
    UB_STORAGE_TYPE: 's3',
    UB_STORAGE_S3_ENDPOINT: 'http://rustfs:9000',
    UB_STORAGE_S3_REGION: 'us-east-1',
    UB_STORAGE_S3_BUCKET: 'demo',
    UB_STORAGE_S3_PUBLIC_BUCKET: 'demo-public',
    UB_STORAGE_S3_ACCESS_KEY: 'key',
    UB_STORAGE_S3_SECRET_KEY: 'secret',
    UB_STORAGE_S3_PATH_STYLE: 'true',
    UB_STORAGE_S3_CREATE_BUCKET: 'true',
  });
  assert.equal(config.storage.type, 's3');
  assert.equal(config.storage.s3.endpoint, 'http://rustfs:9000');
  assert.equal(config.storage.s3.createBucket, true);
});

test('the app URL, for the links in emails: http(s), no trailing slash; verified emails optional', () => {
  for (const url of ['http://localhost:10100', 'https://app.example.com', 'https://example.com/app']) {
    assert.equal(loadConfig({ ...REQUIRED, UB_APP_URL: url }).appUrl, url);
  }
  for (const url of ['https://app.example.com/', 'app.example.com', 'ftp://x.com', 'https://x.com?a=1']) {
    assert.throws(
      () => loadConfig({ ...REQUIRED, UB_APP_URL: url }),
      (e: unknown) => {
        assert.ok(e instanceof ConfigError);
        assert.deepEqual(e.problems, [
          `app-url (UB_APP_URL) must be an http(s) URL without a trailing slash, e.g. https://app.example.com, got: ${url}`,
        ]);
        return true;
      },
    );
  }
  assert.equal(loadConfig({ ...REQUIRED, UB_AUTH_REQUIRE_VERIFIED_EMAIL: 'true' }).auth.requireVerifiedEmail, true);
});

test('login providers: on when their settings are set, all of them required; password login can be turned off', () => {
  const config = loadConfig({
    ...REQUIRED,
    UB_BACKEND_URL: 'https://api.example.com',
    UB_AUTH_PROVIDERS_GOOGLE_CLIENT_ID: 'g-id',
    UB_AUTH_PROVIDERS_GOOGLE_CLIENT_SECRET: 'g-secret',
    UB_AUTH_PROVIDERS_MICROSOFT_CLIENT_ID: 'm-id',
    UB_AUTH_PROVIDERS_MICROSOFT_CLIENT_SECRET: 'm-secret',
    UB_AUTH_PROVIDERS_MICROSOFT_TENANT: 'common',
    UB_AUTH_PROVIDERS_APPLE_CLIENT_ID: 'com.example.web',
    UB_AUTH_PROVIDERS_APPLE_TEAM_ID: 'TEAM',
    UB_AUTH_PROVIDERS_APPLE_KEY_ID: 'KEY',
    UB_AUTH_PROVIDERS_APPLE_PRIVATE_KEY: 'line1\nline2',
    UB_AUTH_PROVIDERS_OIDC_ISSUER: 'https://sso.example.com/realms/app',
    UB_AUTH_PROVIDERS_OIDC_CLIENT_ID: 'o-id',
    UB_AUTH_PROVIDERS_OIDC_CLIENT_SECRET: 'o-secret',
    UB_AUTH_PROVIDERS_OIDC_NAME: 'Single sign-on',
    UB_AUTH_PASSWORD_LOGIN: 'false',
  });
  assert.equal(config.backendUrl, 'https://api.example.com');
  assert.equal(config.auth.passwordLogin, false);
  assert.deepEqual(config.auth.providers, {
    google: { clientId: 'g-id', clientSecret: 'g-secret' },
    microsoft: { clientId: 'm-id', clientSecret: 'm-secret', tenant: 'common' },
    apple: { clientId: 'com.example.web', teamId: 'TEAM', keyId: 'KEY', privateKey: 'line1\nline2' },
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
        UB_BACKEND_URL: 'https://api.example.com/',
        UB_AUTH_PROVIDERS_GITHUB_CLIENT_ID: 'id',
        UB_AUTH_PROVIDERS_OIDC_ISSUER: 'https://sso.example.com/',
      }),
    (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [
        'backend-url (UB_BACKEND_URL) must be an http(s) URL without a trailing slash, got: https://api.example.com/',
        'auth.providers.github.client-secret (UB_AUTH_PROVIDERS_GITHUB_CLIENT_SECRET) is required',
        'auth.providers.oidc.client-id (UB_AUTH_PROVIDERS_OIDC_CLIENT_ID) is required',
        'auth.providers.oidc.client-secret (UB_AUTH_PROVIDERS_OIDC_CLIENT_SECRET) is required',
        'auth.providers.oidc.issuer (UB_AUTH_PROVIDERS_OIDC_ISSUER) must be an http(s) URL without a trailing slash, got: https://sso.example.com/',
        'auth.providers.oidc.name (UB_AUTH_PROVIDERS_OIDC_NAME) is required',
      ]);
      return true;
    },
  );
  assert.throws(
    () => loadConfig({ ...REQUIRED, UB_AUTH_PASSWORD_LOGIN: 'false' }),
    (e: unknown) =>
      e instanceof ConfigError &&
      e.problems[0] ===
        'auth.password-login (UB_AUTH_PASSWORD_LOGIN) false needs another way to log in: a login provider (docs/social-login.md) or ' +
          'auth.email-login.enabled (docs/passwordless.md)',
  );
  // Email login alone is enough.
  const emailOnly = loadConfig({
    ...REQUIRED,
    UB_AUTH_PASSWORD_LOGIN: 'false',
    UB_AUTH_EMAIL_LOGIN_ENABLED: 'true',
    UB_AUTH_EMAIL_LOGIN_SIGNUP: 'false',
  }).auth;
  assert.deepEqual([emailOnly.passwordLogin, emailOnly.emailLogin, emailOnly.emailLoginSignup], [false, true, false]);
});

test('passkeys (docs/passwordless.md): off when not written; the RP ID is the app host or a parent domain', () => {
  assert.equal(loadConfig(REQUIRED).auth.passkeys, null);
  assert.throws(
    () => loadConfig({ ...REQUIRED, UB_AUTH_PASSKEYS_ENABLED: 'true' }),
    (e: unknown) =>
      e instanceof ConfigError &&
      e.problems.join(' | ') ===
        [
          'auth.passkeys.rp-id (UB_AUTH_PASSKEYS_RP_ID) is required',
          'auth.passkeys.rp-name (UB_AUTH_PASSKEYS_RP_NAME) is required',
        ].join(' | '),
  );
  const passkeys = { ...REQUIRED, UB_AUTH_PASSKEYS_ENABLED: 'true', UB_AUTH_PASSKEYS_RP_NAME: 'App' };
  assert.deepEqual(loadConfig({ ...passkeys, UB_AUTH_PASSKEYS_RP_ID: 'app.example.com' }).auth.passkeys, {
    rpId: 'app.example.com',
    rpName: 'App',
    origins: ['https://app.example.com'],
  });
  // A parent domain: the passkeys work on its subdomains, so the CORS origins under it are accepted, the others not.
  const parent = loadConfig({
    ...REQUIRED,
    UB_AUTH_PASSKEYS_ENABLED: 'true',
    UB_AUTH_PASSKEYS_RP_ID: 'Example.com',
    UB_AUTH_PASSKEYS_RP_NAME: 'Example',
    UB_CORS_ORIGINS: 'https://admin.example.com,https://other.dev,https://app.example.com',
  }).auth.passkeys;
  assert.deepEqual(parent, {
    rpId: 'example.com',
    rpName: 'Example',
    origins: ['https://app.example.com', 'https://admin.example.com'],
  });
  for (const rpId of ['other.dev', 'pp.example.com', 'x.app.example.com']) {
    assert.throws(
      () => loadConfig({ ...passkeys, UB_AUTH_PASSKEYS_RP_ID: rpId }),
      (e: unknown) =>
        e instanceof ConfigError &&
        e.problems[0] ===
          `auth.passkeys.rp-id (UB_AUTH_PASSKEYS_RP_ID) must be the host of app-url or a parent domain of it, got: ${rpId}`,
    );
  }
});

test('two-factor (docs/two-factor.md): off when not written; its issuer; the required roles', () => {
  assert.equal(loadConfig(REQUIRED).auth.twoFactor, null);
  assert.throws(
    () => loadConfig({ ...REQUIRED, UB_AUTH_TWO_FACTOR_ENABLED: 'true' }),
    (e: unknown) =>
      e instanceof ConfigError && e.problems[0] === 'auth.two-factor.issuer (UB_AUTH_TWO_FACTOR_ISSUER) is required',
  );
  assert.deepEqual(
    loadConfig({
      ...REQUIRED,
      UB_AUTH_TWO_FACTOR_ENABLED: 'true',
      UB_AUTH_TWO_FACTOR_ISSUER: 'Example',
      UB_AUTH_TWO_FACTOR_REQUIRED_ROLES: ' admin, support ,',
    }).auth.twoFactor,
    { issuer: 'Example', requiredRoles: ['admin', 'support'] },
  );
  assert.throws(
    () => loadConfig({ ...REQUIRED, UB_AUTH_TWO_FACTOR_REQUIRED_ROLES: 'admin' }),
    (e: unknown) =>
      e instanceof ConfigError &&
      e.problems[0] ===
        'auth.two-factor.required-roles (UB_AUTH_TWO_FACTOR_REQUIRED_ROLES) needs auth.two-factor.enabled',
  );
});

test('external mode (docs/external-auth.md): its settings required; default mode features off, their settings ignored', () => {
  // Without default mode's settings: external mode doesn't read them (a warning names any given).
  const {
    UB_AUTH_SECRET: _secret,
    UB_AUTH_COOKIE_SECURE: _cookie,
    UB_AUTH_RATE_LIMIT: _rate,
    UB_AUTH_PASSWORD_LOGIN: _password,
    ...base
  } = REQUIRED;
  const config = loadConfig({
    ...base,
    UB_AUTH_MODE: 'external',
    UB_AUTH_EXTERNAL_ISSUER: 'https://login.example.com/realms/company',
    UB_AUTH_EXTERNAL_AUDIENCE: 'shop-api',
    UB_AUTH_EXTERNAL_CLIENT_ID: 'shop',
    UB_AUTH_EXTERNAL_ROLES_CLAIM: 'realm_access.roles',
    UB_AUTH_EXTERNAL_SCOPE: 'openid email profile',
    UB_AUTH_PASSKEYS_ENABLED: 'true',
    UB_AUTH_EMAIL_LOGIN_ENABLED: 'true',
  });
  assert.equal(config.auth.mode, 'external');
  assert.deepEqual(config.auth.external, {
    issuer: 'https://login.example.com/realms/company',
    audience: 'shop-api',
    clientId: 'shop',
    rolesClaim: 'realm_access.roles',
    scope: 'openid email profile',
  });
  assert.equal(config.auth.passwordLogin, false);
  assert.equal(config.auth.emailLogin, false);
  assert.equal(config.auth.passkeys, null);
  assert.deepEqual(config.warnings, [
    'external mode (docs/external-auth.md) ignores UB_AUTH_EMAIL_LOGIN_ENABLED, UB_AUTH_PASSKEYS_ENABLED',
  ]);

  assert.throws(
    () => loadConfig({ ...base, UB_AUTH_MODE: 'external', UB_AUTH_EXTERNAL_ISSUER: 'https://login.example.com/' }),
    (e: unknown) =>
      e instanceof ConfigError &&
      e.problems.join(' | ') ===
        [
          'auth.external.issuer (UB_AUTH_EXTERNAL_ISSUER) must be an http(s) URL without a trailing slash, got: https://login.example.com/',
          'auth.external.audience (UB_AUTH_EXTERNAL_AUDIENCE) is required',
          'auth.external.client-id (UB_AUTH_EXTERNAL_CLIENT_ID) is required',
          'auth.external.scope (UB_AUTH_EXTERNAL_SCOPE) is required',
        ].join(' | '),
  );
  assert.throws(
    () => loadConfig({ ...REQUIRED, UB_AUTH_MODE: 'keycloak' }),
    (e: unknown) =>
      e instanceof ConfigError &&
      e.problems[0] === 'auth.mode (UB_AUTH_MODE) must be one of default, external, got: keycloak',
  );
  assert.throws(
    () => loadConfig({ ...REQUIRED, UB_AUTH_EXTERNAL_AUDIENCE: 'shop-api' }),
    (e: unknown) =>
      e instanceof ConfigError &&
      e.problems[0] === 'auth.external.audience (UB_AUTH_EXTERNAL_AUDIENCE) needs auth.mode: external',
  );

  // UB_AUTH_EXTERNAL_SCOPE: spaces tidied, openid required; the login server is default mode's.
  const external = {
    ...base,
    UB_AUTH_MODE: 'external',
    UB_AUTH_EXTERNAL_ISSUER: 'https://login.example.com/auth',
    UB_AUTH_EXTERNAL_AUDIENCE: 'shop-api',
    UB_AUTH_EXTERNAL_CLIENT_ID: 'shop',
  };
  assert.equal(
    loadConfig({ ...external, UB_AUTH_EXTERNAL_SCOPE: ' openid  email profile offline_access ' }).auth.external!.scope,
    'openid email profile offline_access',
  );
  assert.throws(
    () => loadConfig({ ...external, UB_AUTH_EXTERNAL_SCOPE: 'email', UB_AUTH_LOGIN_SERVER: 'true' }),
    (e: unknown) =>
      e instanceof ConfigError &&
      e.problems.join(' | ') ===
        [
          'auth.external.scope (UB_AUTH_EXTERNAL_SCOPE) must include openid, got: email',
          'auth.login-server (UB_AUTH_LOGIN_SERVER) needs default mode: the login server has its own accounts',
        ].join(' | '),
  );
  assert.equal(loadConfig({ ...REQUIRED, UB_AUTH_LOGIN_SERVER: 'true' }).auth.loginServer, true);
});

test('auth.rate-limit: as written; off warns outside local', () => {
  assert.equal(loadConfig(REQUIRED).auth.rateLimit, true);
  const off = loadConfig({ ...REQUIRED, UB_AUTH_RATE_LIMIT: 'false' });
  assert.equal(off.auth.rateLimit, false);
  assert.ok(!off.warnings.some((w) => w.includes('UB_AUTH_RATE_LIMIT')), 'local: no warning');
  const staging = loadConfig({ ...REQUIRED, UB_ENV: 'staging', UB_AUTH_RATE_LIMIT: 'false' });
  assert.ok(staging.warnings.some((w) => w.includes('auth.rate-limit (UB_AUTH_RATE_LIMIT) false')));
});
