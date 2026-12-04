import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';

import { ConfigError, loadConfig } from '../src/config.ts';

const REQUIRED = { DB_NAME: 'demo', DB_APP_USER: 'demo_app', DB_APP_PASSWORD: 'secret' };

test('defaults, like the Java backend', () => {
  const config = loadConfig(REQUIRED);
  assert.equal(config.mode, 'prod');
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
  });
  assert.deepEqual(config.auth, { cookieName: 'monobase_session', sessionDays: 30, cookieSecure: true });
  assert.equal(config.storage.type, 'local');
  assert.equal(config.storage.local.path, resolve('data/storage'));
  assert.equal(config.storage.s3.region, 'auto');
});

test('environment variables win over the project defaults; empty counts as unset', () => {
  const config = loadConfig(
    { ...REQUIRED, BACKEND_PORT: '10101', DB_PORT: '', MONOBASE_ENV: 'staging' },
    { BACKEND_PORT: '9999', DB_PORT: '10102', MONOBASE_DB_LOCATION: '../db' },
  );
  assert.equal(config.port, 10101);
  assert.equal(config.db.port, 10102);
  assert.equal(config.environment, 'staging');
  assert.equal(config.db.location, resolve('../db'));
});

test('mode: dev or prod; the session cookie is HTTPS-only in prod unless configured', () => {
  assert.equal(loadConfig({ ...REQUIRED, MONOBASE_MODE: 'dev' }).mode, 'dev');
  assert.equal(loadConfig({ ...REQUIRED, MONOBASE_MODE: 'PROD' }).mode, 'prod');
  assert.equal(loadConfig({ ...REQUIRED, MONOBASE_MODE: 'dev' }).auth.cookieSecure, false);
  assert.equal(loadConfig({ ...REQUIRED, MONOBASE_MODE: 'dev', AUTH_COOKIE_SECURE: 'true' }).auth.cookieSecure, true);
  assert.equal(loadConfig({ ...REQUIRED, AUTH_COOKIE_SECURE: 'false' }).auth.cookieSecure, false);
});

test('only known modes and environments are accepted', () => {
  for (const environment of ['local', 'staging', 'production']) {
    assert.equal(loadConfig({ ...REQUIRED, MONOBASE_ENV: environment }).environment, environment);
  }
  assert.throws(
    () => loadConfig({ ...REQUIRED, MONOBASE_MODE: 'debug', MONOBASE_ENV: 'prod' }),
    (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [
        "MONOBASE_MODE must be 'dev' or 'prod', got: debug",
        'MONOBASE_ENV must be one of local, staging, production, got: prod',
      ]);
      return true;
    },
  );
});

test('every problem is listed at once', () => {
  assert.throws(
    () => loadConfig({ DB_PORT: 'abc', AUTH_COOKIE_SECURE: 'yes', STORAGE_TYPE: 'ftp' }),
    (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [
        "STORAGE_TYPE must be 'local' or 's3', got: ftp",
        'DB_PORT must be a port number, got: abc',
        'DB_NAME is required',
        'DB_APP_USER is required',
        'DB_APP_PASSWORD is required',
        'AUTH_COOKIE_SECURE must be true or false, got: yes',
      ]);
      return true;
    },
  );
});

test('s3 storage requires its bucket and keys', () => {
  assert.throws(() => loadConfig({ ...REQUIRED, STORAGE_TYPE: 's3' }), (e: unknown) => {
    assert.ok(e instanceof ConfigError);
    assert.deepEqual(e.problems, ['S3_BUCKET is required', 'S3_ACCESS_KEY is required', 'S3_SECRET_KEY is required']);
    return true;
  });
  const config = loadConfig({
    ...REQUIRED,
    STORAGE_TYPE: 's3',
    S3_ENDPOINT: 'http://rustfs:9000',
    S3_BUCKET: 'demo',
    S3_ACCESS_KEY: 'key',
    S3_SECRET_KEY: 'secret',
    S3_CREATE_BUCKET: 'true',
  });
  assert.equal(config.storage.type, 's3');
  assert.equal(config.storage.s3.endpoint, 'http://rustfs:9000');
  assert.equal(config.storage.s3.createBucket, true);
});
