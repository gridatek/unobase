/**
 * The allowed origins of cross-origin requests (docs/deploy/README.md), as settings. The answers: endpoints.it.ts.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TEST_SETTINGS } from '@unobase/testing/settings';

import { ConfigError, loadConfig } from '../../core/src/config.ts';
import { isOrigin } from '../../core/src/cors.ts';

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
