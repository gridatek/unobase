/**
 * The allowed origins of cross-origin requests (docs/deploy/README.md), as settings. The answers: endpoints.it.ts.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TEST_SETTINGS } from '@unobase/testing/settings';

import { loadConfig } from '../../core/src/config.ts';

test("every frontend's origin is allowed, once; not the backend's own", () => {
  const api = { ...TEST_SETTINGS, url: 'https://api.example.com' };
  assert.deepEqual(loadConfig(api).cors.origins, ['https://app.example.com']);
  assert.deepEqual(loadConfig({ ...api, 'frontends.web.url': 'https://app.example.com', 'frontends.dashboard.url': 'https://admin.example.com' }).cors.origins, [
    'https://app.example.com',
    'https://admin.example.com',
  ]);
  // An origin has no path: two apps of one address are one.
  assert.deepEqual(
    loadConfig({ ...api, 'frontends.web.url': 'https://example.com/app', 'frontends.dashboard.url': 'https://example.com/admin' }).cors.origins,
    ['https://example.com'],
  );
  // As browsers send it: lowercase, without the usual port.
  assert.deepEqual(loadConfig({ ...api, 'frontends.web.url': 'https://App.example.com:443' }).cors.origins, ['https://app.example.com']);
  // The backend's address (its host forwards /api, or it is one server for both): nothing to allow for that one.
  assert.deepEqual(loadConfig(TEST_SETTINGS).cors.origins, []);
  assert.deepEqual(loadConfig({ ...TEST_SETTINGS, 'frontends.web.url': 'https://app.example.com', 'frontends.dashboard.url': 'https://admin.example.com' }).cors.origins, ['https://admin.example.com']);
});
