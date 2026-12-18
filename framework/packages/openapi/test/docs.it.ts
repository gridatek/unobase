/**
 * Swagger UI at /docs (dev mode, docs/database/openapi.md) in a real browser: it renders the document, OpenAPI 3.2, its
 * QUERY operations too. No other test opens the page (the demo's E2E runs outside dev mode), so a change of Swagger UI's
 * version (spec/swagger-ui.html, from jsDelivr) or of the spec's can't break it silently. Needs Docker, Chromium
 * (npx playwright install chromium) and the network (jsDelivr).
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { type Browser, chromium } from '@playwright/test';
import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

let db: Database;
let dev: RunningServer;
let browser: Browser;

before(async () => {
  db = await startDatabase();
  // A function answering QUERY, its main method, and POST.
  await db.owner.unsafe(`
    CREATE FUNCTION public.docs_search(filter jsonb) RETURNS jsonb STABLE LANGUAGE sql AS $$ SELECT filter $$;
    COMMENT ON FUNCTION public.docs_search(jsonb) IS E'Searches.\\n@method query, post';`);
  dev = await start({ env: { ...db.env(), UB_DEV_MODE: 'true' }, handleSignals: false });
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await dev?.close();
  await db?.stop();
});

test('/docs: Swagger UI renders the OpenAPI 3.2 document, a function\'s QUERY operation included', async () => {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://localhost:${dev.port}/docs`);
  // Rendered: its operations, not an error about the document.
  await page.locator('.swagger-ui .opblock').first().waitFor({ timeout: 60_000 });
  const text = await page.locator('.swagger-ui').innerText();
  assert.doesNotMatch(text, /valid version field|Unable to render this definition/);
  assert.match(await page.locator('.swagger-ui .info .version-stamp, .swagger-ui .info small').allInnerTexts().then((t) => t.join(' ')), /OAS 3\.2/);
  const methods = await page.locator('.swagger-ui .opblock-summary-method').allInnerTexts();
  assert.ok(methods.includes('QUERY'), `the operations' methods: ${[...new Set(methods)].join(', ')}`);
  assert.deepEqual(errors, []);
  await page.close();
});
