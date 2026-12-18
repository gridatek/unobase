/**
 * Cross-origin requests (docs/deploy/README.md): the rules, and cors-origins.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TEST_SETTINGS } from '@unobase/testing/settings';

import { ConfigError, loadConfig } from '../../core/src/config.ts';
import { cors, isOrigin } from '../../core/src/cors.ts';
import { ApiError } from '../../core/src/errors.ts';
import { TestApp } from './router-app.ts';

const APP = 'https://app.example.com';

function app(): TestApp {
  const hono = new TestApp();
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
  assert.equal(ok.headers.get('Access-Control-Allow-Methods'), 'GET, QUERY, POST, PUT, PATCH, DELETE');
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

test('cors-origins: comma-separated, frontend.url only when not written, every bad entry reported', () => {
  // frontend.url on another origin than backend.url: allowed without cors-origins.
  const base = { ...TEST_SETTINGS, 'frontend.url': 'http://a.com' };
  assert.deepEqual(loadConfig(base).cors.origins, ['http://a.com']);
  assert.deepEqual(loadConfig({ ...base, 'cors-origins': ' https://a.com , http://localhost:10100,' }).cors.origins, [
    'https://a.com',
    'http://localhost:10100',
    'http://a.com',
  ]);
  assert.throws(
    () => loadConfig({ ...base, 'cors-origins': 'https://a.com/,*' }),
    (e: unknown) => {
      assert.ok(e instanceof ConfigError);
      assert.deepEqual(e.problems, [
        'cors-origins: "https://a.com/" is not an origin (scheme://host[:port], no path or trailing slash)',
        'cors-origins: "*" is not an origin (scheme://host[:port], no path or trailing slash)',
      ]);
      return true;
    },
  );
});
