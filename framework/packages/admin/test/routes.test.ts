/**
 * The admin API's rule (docs/features/admin.md): a user with the admin role; without logging in only in dev mode, in the
 * local environment, from this machine, and never through a proxy. Without a database: the rule runs before the route.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Db } from '@unobase/core';
import { Context, createErrorHandler, Router } from '@unobase/core/internal';

import { adminRoutes } from '../src/routes.ts';

/** Every query answers no rows: what's tested is whether the rule lets the request reach the route. */
const db = { sql: () => Promise.resolve([]) } as unknown as Db;

function admin(devMode: boolean, environment: string): Router {
  const app = new Router();
  adminRoutes(app, { db, project: 'demo', devMode, environment });
  return app;
}

async function status(app: Router, address: string, headers: Record<string, string> = {}): Promise<number> {
  const c = new Context(new Request('http://localhost/admin/api/schedules', { headers }), address);
  return (await app.dispatch(c, createErrorHandler(false)))!.status;
}

test('without logging in: dev mode, the local environment, from this machine, not through a proxy', async () => {
  const local = admin(true, 'local');
  for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(await status(local, address), 200, address);
  // From the network.
  assert.equal(await status(local, '203.0.113.9'), 401);
  // Through a proxy on this machine (Caddy, nginx, a dev server's): the browser is elsewhere.
  assert.equal(await status(local, '127.0.0.1', { 'X-Forwarded-For': '203.0.113.9' }), 401, 'X-Forwarded-For');
  assert.equal(await status(local, '127.0.0.1', { Forwarded: 'for=203.0.113.9' }), 401, 'Forwarded');
  assert.equal(await status(local, '127.0.0.1', { 'X-Real-IP': '203.0.113.9' }), 401, 'X-Real-IP (nginx)');
  // Dev mode outside the local environment (debugging in production): the admin needs a login, from anywhere.
  for (const environment of ['staging', 'production', 'qa-eu']) {
    assert.equal(await status(admin(true, environment), '127.0.0.1'), 401, environment);
  }
  // Not in dev mode.
  assert.equal(await status(admin(false, 'local'), '127.0.0.1'), 401);
});
