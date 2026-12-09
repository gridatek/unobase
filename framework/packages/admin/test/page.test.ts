/**
 * The admin frontend at /admin/ (docs/features/admin.md): a build's files, from memory; the paths of the app answer index.html;
 * the API is not here.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { Context, Router } from '@unobase/core/internal';

import { pageRoutes, readPage } from '../src/page.ts';

const build = mkdtempSync(join(tmpdir(), 'admin-page-'));
writeFileSync(join(build, 'index.html'), '<base href="/admin/"><app-root></app-root>');
writeFileSync(join(build, 'main-ABCD1234.js'), 'console.log(1)');
writeFileSync(join(build, 'config.json'), '{ "backendUrl": "" }');
mkdirSync(join(build, 'media'));
writeFileSync(join(build, 'media', 'logo.svg'), '<svg/>');
after(() => rmSync(build, { recursive: true, force: true }));

const app = new Router();
pageRoutes(app, readPage(build)!, { authClientId: 'shop-admin' });
app.get('/admin/api/overview', () => Response.json({ project: 'demo' }));

async function get(path: string): Promise<Response> {
  const response = await app.dispatch(
    new Context(new Request(`http://localhost${path}`)),
    () => new Response(null, { status: 500 }),
  );
  return response ?? new Response(null, { status: 404 });
}

test('no build, no page', () => {
  assert.equal(readPage(join(build, 'nowhere')), null);
});

test('the page and its files, with their types and caching', async () => {
  const index = await get('/admin/');
  assert.equal(index.status, 200);
  assert.match(index.headers.get('Content-Type')!, /^text\/html/);
  assert.equal(index.headers.get('Cache-Control'), 'no-cache');
  assert.match(await index.text(), /app-root/);

  const script = await get('/admin/main-ABCD1234.js');
  assert.match(script.headers.get('Content-Type')!, /^text\/javascript/);
  assert.match(script.headers.get('Cache-Control')!, /immutable/);
  // Written per deployment: never cached for good.
  assert.equal((await get('/admin/config.json')).headers.get('Cache-Control'), 'no-cache');
  assert.equal(await (await get('/admin/media/logo.svg')).text(), '<svg/>');
});

test('a page of the app answers index.html; a missing file, 404', async () => {
  for (const path of ['/admin/users', '/admin/jobs', '/admin/emails/']) {
    assert.match(await (await get(path)).text(), /app-root/, path);
  }
  assert.equal((await get('/admin/missing.js')).status, 404);
  assert.equal((await get('/admin/../package.json')).status, 404);
  const redirect = await get('/admin');
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get('Location'), '/admin/');
});

test('the API is not the page', async () => {
  assert.deepEqual(await (await get('/admin/api/overview')).json(), { project: 'demo' });
  assert.equal((await get('/admin/api/nothing')).status, 404);
});

test("config.json: the backend's, not the build's: the API here, the admin page's own client at the login server", async () => {
  const response = await get('/admin/config.json');
  assert.equal(response.headers.get('Content-Type'), 'application/json');
  assert.equal(response.headers.get('Cache-Control'), 'no-cache');
  assert.deepEqual(await response.json(), { backendUrl: '', storageUrl: '', authClientId: 'shop-admin' });
});
