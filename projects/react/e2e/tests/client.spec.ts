import { basename, join } from 'node:path';

import { expect, test } from '@playwright/test';

import { addNote, button, signUp } from './pages';

/** `@unobase/client` in a browser, where Node can't try it (docs/get-started/client.md). */
test("opened on one of its pages, the app reads its config.json at the site's root", async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.endsWith('config.json')) asked.push(pathname);
  });
  await page.goto('/auth/sign-in');
  await expect(button(page, 'Sign In')).toBeVisible();
  expect(asked).toEqual(['/config.json']);
});

test("a web worker's client is the page's user: the cookie is its session too", async ({ page }) => {
  await signUp(page);
  await addNote(page, 'Read by a worker');
  await page.route('**/worker/*', (route) => {
    const file = basename(new URL(route.request().url()).pathname);
    if (file !== 'main.js') return route.fulfill({ path: join(__dirname, '../../../../framework/packages/client/dist', file) });
    return route.fulfill({
      contentType: 'text/javascript',
      body: `import { createClient } from './index.js';
        createClient().rpc('my_notes').then((notes) => postMessage(notes.map(({ note }) => note)), (e) => postMessage(String(e)));`,
    });
  });
  const notes = await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const worker = new Worker('/worker/main.js', { type: 'module' });
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = ({ message }) => reject(new Error(message));
      }),
  );
  expect(notes).toEqual(['Read by a worker']);
});
