/**
 * `unobase frontend-config` (docs/get-started/cli.md): each frontend's config.json, from its settings and the backend's
 * address, written in its `config-dir` (from the Unobase folder). The frontend reads it at startup
 * (`loadConfig()` of @unobase/client): it never reads unobase.yaml.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';

import { parseDocument } from 'yaml';

const main = resolve(import.meta.dirname, '../src/main.ts');
const dir = mkdtempSync(join(tmpdir(), 'frontend-config-'));
after(() => rmSync(dir, { recursive: true, force: true }));

function unobase(cwd: string, args: string[], env: Record<string, string> = {}) {
  // UB_DEV_MODE: this run's only (the shell's own would change devMode).
  return spawnSync(process.execPath, [main, ...args], {
    cwd,
    env: { ...process.env, UB_DEV_MODE: '', ...env },
    encoding: 'utf8',
  });
}

/** A key of a settings file, written as YAML (the path, e.g. ['apps', 'web', 'config-dir']). */
function set(file: string, path: string[], value: unknown): void {
  const doc = parseDocument(readFileSync(file, 'utf8'));
  doc.setIn(path, value);
  writeFileSync(file, doc.toString());
}

/** A new project, as `unobase init` makes it, its frontend and its backend apart: its Unobase folder. */
function project(name: string): string {
  const folder = join(dir, name, 'unobase');
  mkdirSync(folder, { recursive: true });
  const init = unobase(folder, ['init', '--name', name]);
  assert.equal(init.status, 0, init.stderr);
  set(join(folder, 'unobase.yaml'), ['apps'], {
    web: { type: 'frontend', url: `https://${name}.com` },
    api: { type: 'backend', url: `https://api.${name}.com`, port: 3000, 'max-body-size-kb': 1024, 'function-timeout-seconds': 30 },
  });
  set(join(folder, 'unobase-local.yaml'), ['apps'], { web: { url: 'http://localhost:10100' }, api: { url: 'http://localhost:10101', port: 10101 } });
  return folder;
}

const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'));

test("local: config.json in the frontend's config-dir, from the Unobase folder; the frontend's values only", () => {
  const folder = project('shop');
  const local = join(folder, 'unobase-local.yaml');
  // Not said where: refused, with where to say it.
  const none = unobase(folder, ['frontend-config']);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /apps\.web\.config-dir is not set for local/);
  assert.match(none.stderr, /unobase-local\.yaml/);

  set(local, ['apps', 'web', 'config-dir'], '../frontend/public');
  set(local, ['storage', 'public-url'], 'http://localhost:10303/shop-public');
  const written = unobase(folder, ['frontend-config']);
  assert.equal(written.status, 0, written.stderr);
  const file = join(dir, 'shop', 'frontend', 'public', 'config.json');
  assert.equal(written.stdout, 'Wrote ../frontend/public/config.json\n');
  assert.deepEqual(json(file), {
    app: 'web',
    backendUrl: 'http://localhost:10101',
    storageUrl: 'http://localhost:10303/shop-public',
    defaultLocale: 'en',
    authClientId: '',
    devMode: false,
  });
  // Nothing of the backend's: no secret, no database.
  assert.doesNotMatch(readFileSync(file, 'utf8'), /password|secret|db/i);
});

test("another environment: its own values, its ${…} from the variables (named when missing)", () => {
  const folder = project('helpdesk');
  const file = join(folder, 'unobase.yaml');
  set(file, ['apps', 'web', 'config-dir'], '../dist/production');
  set(file, ['apps', 'api', 'url'], '${API_URL}');
  set(file, ['default-locale'], 'fr');
  const missing = unobase(folder, ['frontend-config', '--env', 'production']);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /API_URL/);

  const written = unobase(folder, ['frontend-config', '--env', 'production'], { API_URL: 'https://api.helpdesk.com' });
  assert.equal(written.status, 0, written.stderr);
  const config = join(dir, 'helpdesk', 'dist', 'production', 'config.json');
  assert.ok(existsSync(config));
  assert.deepEqual(json(config), {
    app: 'web',
    backendUrl: 'https://api.helpdesk.com',
    storageUrl: '',
    defaultLocale: 'fr',
    authClientId: '',
    devMode: false,
  });
});

test("authClientId: empty, the backend's client (GET /api/auth/config); a frontend's auth-client-id for its own", () => {
  const folder = project('partner');
  const file = join(folder, 'unobase.yaml');
  set(file, ['apps', 'web', 'config-dir'], '../web');
  const out = join(dir, 'partner', 'web', 'config.json');
  // External mode: the backend's client reaches the frontend through GET /api/auth/config, never copied here (it would
  // go stale when the ID changes).
  set(file, ['auth', 'mode'], 'external');
  set(file, ['auth', 'external', 'client-id'], 'partner');
  assert.equal(unobase(folder, ['frontend-config']).status, 0);
  assert.equal(json(out).authClientId, '');

  // A frontend with its own client at the login server (the demo's demo-web): the setting, its ${…} from the variables.
  set(file, ['apps', 'web', 'auth-client-id'], '${PARTNER_WEB_CLIENT}');
  const missing = unobase(folder, ['frontend-config']);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /apps\.web\.auth-client-id: \$\{PARTNER_WEB_CLIENT\} is not set/);
  const written = unobase(folder, ['frontend-config'], { PARTNER_WEB_CLIENT: 'partner-web' });
  assert.equal(written.status, 0, written.stderr);
  assert.equal(json(out).authClientId, 'partner-web');
});

test('several frontends: each its own config.json, the one without a config-dir left out', () => {
  const folder = project('market');
  const file = join(folder, 'unobase.yaml');
  set(file, ['auth', 'mode'], 'external');
  set(file, ['apps', 'web', 'main'], true);
  set(file, ['apps', 'web', 'config-dir'], '../web');
  set(file, ['apps', 'dashboard'], { type: 'frontend', url: 'https://admin.market.com', 'config-dir': '../dashboard/public', 'auth-client-id': 'market-admin' });
  set(file, ['apps', 'kiosk'], { type: 'frontend', url: 'https://kiosk.market.com' });
  const written = unobase(folder, ['frontend-config', '--env', 'production']);
  assert.equal(written.status, 0, written.stderr);
  assert.equal(written.stdout, 'Wrote ../web/config.json\nWrote ../dashboard/public/config.json\n');
  const [web, dashboard] = [json(join(dir, 'market', 'web', 'config.json')), json(join(dir, 'market', 'dashboard', 'public', 'config.json'))];
  assert.deepEqual([web.backendUrl, web.authClientId], ['https://api.market.com', '']);
  assert.deepEqual([dashboard.backendUrl, dashboard.authClientId], ['https://api.market.com', 'market-admin']);

  // Which one the links in emails go to: said before any file is written.
  set(file, ['apps', 'web', 'main'], false);
  const unsaid = unobase(folder, ['frontend-config', '--env', 'production']);
  assert.equal(unsaid.status, 1);
  assert.match(unsaid.stderr, /unobase\.yaml: apps: several frontends \(web, dashboard, kiosk\): main: true in the one where the links in emails go/);
});

test('one server for the pages and the API: no config.json to write', () => {
  const folder = join(dir, 'journal', 'unobase');
  mkdirSync(folder, { recursive: true });
  assert.equal(unobase(folder, ['init', '--name', 'journal']).status, 0);
  const none = unobase(folder, ['frontend-config']);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /no app with type: frontend.*web \(fullstack\) has its pages and its API on one address, and needs no config\.json/s);
});

test('devMode: UB_DEV_MODE, as the backend reads it (true or false; not set: false)', () => {
  const folder = project('notes-dev');
  set(join(folder, 'unobase.yaml'), ['apps', 'web', 'config-dir'], '../web');
  const out = join(dir, 'notes-dev', 'web', 'config.json');
  assert.equal(unobase(folder, ['frontend-config']).status, 0);
  assert.equal(json(out).devMode, false);
  const on = unobase(folder, ['frontend-config'], { UB_DEV_MODE: 'true' });
  assert.equal(on.status, 0, on.stderr);
  assert.equal(json(out).devMode, true);
  const off = unobase(folder, ['frontend-config'], { UB_DEV_MODE: 'false' });
  assert.equal(off.status, 0, off.stderr);
  assert.equal(json(out).devMode, false);
  // Anything else: refused, as the backend refuses it.
  const typo = unobase(folder, ['frontend-config'], { UB_DEV_MODE: 'yes' });
  assert.equal(typo.status, 1);
  assert.match(typo.stderr, /UB_DEV_MODE must be true or false, got: yes/);
});

