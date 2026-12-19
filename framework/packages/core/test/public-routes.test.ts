/** Which addresses `publicRoutes` opens: whatever is unclear stays closed. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkPublicRoutesExist, isPublicRoute } from '../src/public-routes.ts';

const get = (...paths: string[]) => paths.map((path) => ({ method: 'GET', path }));
const open = (path: string, publicRoutes: string[], others: { method: string; path: string }[] = []) =>
  isPublicRoute(path, publicRoutes, () => [...get(...publicRoutes), ...others]);

test('a listed route is open, as it is written; :name stands for one part', () => {
  assert.equal(open('/rpc/hello', ['/rpc/hello']), true);
  assert.equal(open('/', ['/']), true);
  assert.equal(open('/shop/tea', ['/shop/:name']), true);
  for (const path of ['/rpc/hello/', '/rpc/Hello', '/rpc/hell%6f', '/rpc/hello2', '/rpc', '/rpc/hello/more']) {
    assert.equal(open(path, ['/rpc/hello']), false, path);
  }
  for (const path of ['/shop', '/shop/', '/shop/a/b']) assert.equal(open(path, ['/shop/:name']), false, path);
});

test("another route of the project that may answer keeps it closed, in each framework's way of reading an address", () => {
  const closedBy = (route: string, path: string, method = 'GET') =>
    !open(path, ['/shop/:name'], [{ method, path: route }]);
  assert.ok(closedBy('/shop/export', '/shop/export'));
  assert.ok(closedBy('/shop/export', '/shop/EXPORT'));
  assert.ok(closedBy('/shop/Export', '/shop/export'));
  assert.ok(closedBy('/shop/export', '/shop/%65xport'));
  assert.ok(closedBy('/shop/export/', '/shop/export'));
  assert.ok(closedBy('/shop/:id{[0-9]+}', '/shop/12'));
  assert.ok(closedBy('/shop/*', '/shop/tea'));
  assert.ok(closedBy('/shop{/:id}', '/shop/tea') || closedBy('/:area{/:id}', '/shop/tea'));
  assert.ok(closedBy('/shop/export', '/shop/export', 'ALL'));
  // Not another route, nor a middleware.
  assert.ok(!closedBy('/shop/export', '/shop/tea'));
  assert.ok(!closedBy('/shop/export/all', '/shop/export'));
  assert.ok(!closedBy('/*', '/shop/tea', 'ALL'));
});

test('the framework keeps its own paths, whatever the pattern', () => {
  for (const path of ['/auth/me', '/storage/files', '/realtime/events', '/admin/api', '/actuator/health', '/rpc/a/b']) {
    assert.equal(open(path, ['/:a/:b', '/:a/:b/:c']), false, path);
  }
});

test('a path no route has is refused; not when the adapter has routes it can’t list', () => {
  checkPublicRoutesExist(['/rpc/hello'], get('/rpc/hello'));
  assert.throws(() => checkPublicRoutesExist(['/rpc/helo'], get('/rpc/hello', '/*')), {
    problems: ['publicRoutes: "/rpc/helo" is no route of this backend (its routes: /rpc/hello)'],
  });
  checkPublicRoutesExist(['/nested/hello'], [{ method: 'ALL', path: '*', unlisted: true }]);
});
