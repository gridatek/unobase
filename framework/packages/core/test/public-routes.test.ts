/** Which addresses `publicRoutes` opens: whatever is unclear stays closed. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { RouteInfo } from '../src/http/router.ts';
import { checkPublicRoutes, checkPublicRoutesExist, checkPublicRoutesOpen, isPublicRoute } from '../src/public-routes.ts';

const get = (...paths: string[]) => paths.map((path) => ({ method: 'GET', path }));
const open = (path: string, publicRoutes: string[], others: RouteInfo[] = [], sent = path) =>
  isPublicRoute({ method: 'GET', path, sent }, publicRoutes, () => [...get(...publicRoutes), ...others]);

test("the framework's paths are under /api, but the admin page; the rest is the project's, under /api too", () => {
  for (const path of [
    ...['/api/auth', '/api/auth/hello', '/api/rpc', '/api/rpc/a/b', '/api/storage/files', '/api/realtime/events'],
    ...['/api/admin/users', '/api/health', '/api/openapi.json', '/api/docs', '/admin', '/admin/users'],
  ]) {
    assert.throws(() => checkPublicRoutes([path]), { problems: [`publicRoutes: "${path}" is a path of the framework`] }, path);
  }
  checkPublicRoutes(['/api', '/api/orders', '/api/authors', '/api/storage-boxes', '/api/rpc/hello']);
  checkPublicRoutes(['/auth/sign-in', '/rpc', '/storage/files', '/realtime', '/docs', '/openapi.json', '/health']);
});

test('a listed route is open, as it is written; :name stands for one part', () => {
  assert.equal(open('/api/rpc/hello', ['/api/rpc/hello']), true);
  assert.equal(open('/', ['/']), true);
  assert.equal(open('/shop/tea', ['/shop/:name']), true);
  for (const path of ['/api/rpc/hello/', '/api/rpc/Hello', '/api/rpc/hell%6f', '/api/rpc/hello2', '/api/rpc', '/api/rpc/hello/more']) {
    assert.equal(open(path, ['/api/rpc/hello']), false, path);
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
  assert.ok(closedBy('/shop/{*rest}', '/shop/tea', 'ALL'));
  for (const route of ['/shop/te*', '/shop/tea{/*rest}', '/shop/teas?', '/shop/:id.json', '/shop/(tea|pot)']) {
    assert.ok(closedBy(route, '/shop/tea'), route);
  }
  for (const route of ['/shop/pot*', '/shop/pot{/*rest}', '/shop/pots?', '/shop/pot-:id']) {
    assert.ok(!closedBy(route, '/shop/tea'), route);
  }
  assert.ok(closedBy('/:area/:name', '/shop/a%2Fb'));
  assert.ok(closedBy('/shop/a%2Fb', '/shop/a%2fb'));
  // Not another route, nor a middleware.
  assert.ok(!closedBy('/shop/export', '/shop/tea'));
  assert.ok(!closedBy('/shop/export/all', '/shop/export'));
  assert.equal(open('/shop/tea', ['/shop/:name'], [{ method: 'ALL', path: '/*', middleware: true }]), true);
  // Nor one of another method; HEAD is answered by GET's.
  assert.ok(!closedBy('/shop/export', '/shop/export', 'DELETE'));
  const routes = () => [{ method: 'POST', path: '/shop/:name' }, ...get('/*')];
  assert.equal(isPublicRoute({ method: 'POST', path: '/shop/tea' }, ['/shop/:name'], routes), true);
  assert.equal(isPublicRoute({ method: 'HEAD', path: '/shop/tea' }, ['/shop/:name'], routes), false);
});

test('a route given as a regular expression: tested on the address, as the framework does', () => {
  const regular = (pattern: RegExp): RouteInfo => ({ method: 'GET', path: String(pattern), pattern });
  const report = regular(/^\/shop\/report-\d+$/);
  assert.equal(open('/shop/report-1', ['/shop/:name'], [report]), false);
  assert.equal(open('/shop/tea', ['/shop/:name'], [report]), true);
  // A `g` or `y` expression remembers where it stopped: the same answer each time.
  for (const flags of ['g', 'y', 'gi']) {
    const pattern = regular(new RegExp('^/shop/report', flags));
    for (const _ of [1, 2, 3]) assert.equal(open('/shop/report', ['/shop/:name'], [pattern]), false, flags);
  }
  // At startup: refused only if it answers every address of the listed one.
  const listed: RouteInfo = { method: 'GET', path: '/shop/:name' };
  checkPublicRoutesOpen(['/shop/:name'], [listed, report, regular(/^\/shop\/[a-z-]+$/)]);
  assert.throws(() => checkPublicRoutesOpen(['/shop/:name'], [listed, regular(/^\/shop/)]), /would stay closed: GET \/\^\\\/shop\/ answers it too/);
  // It is no path to list, so a typo is still caught next to it.
  assert.throws(() => checkPublicRoutesExist(['/shop/:nam'], [listed, report]), /is no route of this backend \(its routes: \/shop\/:name\)/);
});

test('an address not sent as it is checked stays closed: a framework may route the one sent', () => {
  const sent = (target: string) => open('/shop/tea', ['/shop/:name'], [], target);
  assert.ok(sent('/shop/tea'));
  assert.ok(sent('/shop/tea?a=/./'));
  for (const target of ['/shop/./tea', '/shop/%2E/tea', '/a/../shop/tea', '//host/shop/tea', '/shop\\tea', 'http://host/shop/tea']) {
    assert.ok(!sent(target), target);
  }
});

test('the framework keeps its own paths, whatever the pattern', () => {
  for (const path of ['/api/auth/get-session', '/api/storage/files', '/api/realtime/events', '/api/admin', '/api/health', '/api/rpc/a/b']) {
    assert.equal(open(path, ['/:a/:b', '/:a/:b/:c']), false, path);
  }
});

test('a path no route has is refused; not when the adapter has routes it can’t list', () => {
  checkPublicRoutesExist(['/api/rpc/hello'], get('/api/rpc/hello'));
  assert.throws(() => checkPublicRoutesExist(['/api/rpc/helo'], get('/api/rpc/hello', '/*')), {
    problems: ['publicRoutes: "/api/rpc/helo" is no route of this backend (its routes: /api/rpc/hello)'],
  });
  checkPublicRoutesExist(['/nested/hello'], [{ method: 'ALL', path: '*', unlisted: true }]);
});

test('a route that would always keep a listed one closed is refused', () => {
  const conflict = (listed: RouteInfo, ...others: RouteInfo[]) => () => checkPublicRoutesOpen([listed.path], [listed, ...others]);
  assert.throws(conflict({ method: 'GET', path: '/a/:id' }, { method: 'GET', path: '/*' }), {
    problems: ['publicRoutes: "/a/:id" would stay closed: GET /* answers it too, and needs a login. Give that route a path of its own'],
  });
  assert.throws(conflict({ method: 'GET', path: '/a/b' }, { method: 'ALL', path: '/a/:id' }), /: ALL \/a\/:id answers it too/);
  conflict({ method: 'GET', path: '/a/:id' }, { method: 'GET', path: '/a/export' })();
  conflict({ method: 'POST', path: '/a/:id' }, { method: 'GET', path: '/*' })();
  conflict({ method: 'GET', path: '/a/:id' }, { method: 'ALL', path: '/*', middleware: true })();
  // Next to an express.Router too.
  const router: RouteInfo = { method: 'ALL', path: '*', unlisted: true };
  conflict({ method: 'GET', path: '/a/:id' }, router)();
  assert.throws(conflict({ method: 'GET', path: '/a/:id' }, router, { method: 'GET', path: '/{*all}' }), /GET \/\{\*all\} answers it too/);
});
