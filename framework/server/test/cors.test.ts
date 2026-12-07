/**
 * Cross-origin requests (docs/deployment.md): the rules, and UB_CORS_ORIGINS.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Hono } from 'hono';

import { ConfigError, loadConfig } from '../../core/src/config.ts';
import { cors, isOrigin } from '../../core/src/cors.ts';
import { ApiError, createErrorHandler } from '../../core/src/errors.ts';

const APP = 'https://app.example.com';

function app(): Hono {
  const hono = new Hono();
  hono.onError(createErrorHandler(false));
  hono.use('*', cors([APP]));
  hono.get('/ok', (c) => c.json({ ok: true }));
  hono.get('/fail', () => {
    throw ApiError.unauthorized();
  });
  return hono;
}

const preflight = (origin: string) =>
  app().request('/ok', { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' } });

test('an allowed origin: headers on answers and errors', async () => {
  for (const path of ['/ok', '/fail']) {
    const response = await app().request(path, { headers: { Origin: APP } });
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), APP, path);
    assert.equal(response.headers.get('Access-Control-Allow-Credentials'), 'true', path);
    assert.match(response.headers.get('Vary') ?? '', /Origin/, path);
  }
});

test('other origins and same-origin requests pass through without CORS headers', async () => {
  for (const headers of [{ Origin: 'https://evil.example.com' }, {}]) {
    const response = await app().request('/ok', { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
  }
});

test('preflight: 204 with methods and headers for an allowed origin, 403 otherwise', async () => {
  const ok = await preflight(APP);
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), APP);
  assert.equal(ok.headers.get('Access-Control-Allow-Methods'), 'GET, POST, PUT, PATCH, DELETE');
  assert.equal(ok.headers.get('Access-Control-Allow-Headers'), 'Accept, Authorization, Content-Type, Last-Event-ID');
  assert.equal(ok.headers.get('Access-Control-Max-Age'), '3600');

  const refused = await preflight('https://evil.example.com');
  assert.equal(refused.status, 403);
  assert.deepEqual(await refused.json(), { error: 'forbidden', message: 'Origin not allowed' });
});

test('origins: scheme://host[:port], as browsers send them', () => {
  for (const origin of ['https://app.example.com', 'http://localhost:10100', 'https://example.com:8443']) {
    assert.ok(isOrigin(origin), origin);
  }
  for (const value of [
    '*',
    'app.example.com',
    'https://app.example.com/',
    'https://a.com/x',
    'http://a.com:80',
    'ftp://a.com',
    'https://A.com',
  ]) {
    assert.ok(!isOrigin(value), value);
  }
});

test('UB_CORS_ORIGINS: comma-separated, none by default, every bad entry reported', () => {
  const base = {
    UB_DB_NAME: 'demo',
    UB_DB_APP_USER: 'demo_app',
    UB_DB_APP_PASSWORD: 'x',
    UB_APP_URL: 'http://a.com',
    UB_AUTH_SECRET: 'x'.repeat(32),
  };
  assert.deepEqual(loadConfig(base).cors.origins, []);
  assert.deepEqual(loadConfig({ ...base, UB_CORS_ORIGINS: ' https://a.com , http://localhost:10100,' }).cors.origins, [
    'https://a.com',
    'http://localhost:10100',
  ]);
  assert.throws(
    () => loadConfig({ ...base, UB_CORS_ORIGINS: 'https://a.com/,*' }),
    (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [
        'UB_CORS_ORIGINS: "https://a.com/" is not an origin (scheme://host[:port], no path or trailing slash)',
        'UB_CORS_ORIGINS: "*" is not an origin (scheme://host[:port], no path or trailing slash)',
      ]);
      return true;
    },
  );
});
