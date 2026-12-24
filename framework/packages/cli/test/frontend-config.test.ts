/**
 * `unobase frontend-config` (docs/get-started/cli.md): the frontend's config.json, from the environment's `frontend` and
 * `backend.url` settings, written in `frontend.config-dir` (from the Unobase folder). The frontend reads it at startup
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

/** A key of a settings file, written as YAML (the path, e.g. ['frontend', 'config-dir']). */
function set(file: string, path: string[], value: string): void {
  const doc = parseDocument(readFileSync(file, 'utf8'));
  doc.setIn(path, value);
  writeFileSync(file, doc.toString());
}

/** A new project, as `unobase init` makes it: its Unobase folder. */
function project(name: string): string {
  const folder = join(dir, name, 'unobase');
  mkdirSync(folder, { recursive: true });
  const init = unobase(folder, ['init', '--name', name]);
  assert.equal(init.status, 0, init.stderr);
  return folder;
}

const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'));

test("init writes the frontend section: its URL; the config folder as a comment, in unobase.yaml", () => {
  const folder = project('notes');
  for (const file of ['unobase.yaml', 'unobase-local.yaml']) {
    const text = readFileSync(join(folder, file), 'utf8');
    assert.match(text, /^frontend:\n {2}url: /m, file);
    assert.doesNotMatch(text, /^app-url:/m, file);
  }
  // The project's folder, every environment's (another one sets its own: unobase-production.yaml), not this machine's.
  assert.match(readFileSync(join(folder, 'unobase.yaml'), 'utf8'), /^ {2}# config-dir: \.\.\/frontend\/public/m);
  assert.doesNotMatch(readFileSync(join(folder, 'unobase-local.yaml'), 'utf8'), /config-dir/);
});

test("local: config.json in frontend.config-dir, from the Unobase folder; the frontend's values only", () => {
  const folder = project('shop');
  const local = join(folder, 'unobase-local.yaml');
  // Not said where: refused, with where to say it.
  const none = unobase(folder, ['frontend-config']);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /frontend\.config-dir/);
  assert.match(none.stderr, /unobase-local\.yaml/);

  set(local, ['frontend', 'config-dir'], '../frontend/public');
  set(local, ['storage', 'public-url'], 'http://localhost:10303/shop-public');
  const written = unobase(folder, ['frontend-config']);
  assert.equal(written.status, 0, written.stderr);
  const file = join(dir, 'shop', 'frontend', 'public', 'config.json');
  assert.match(written.stdout, /config\.json/);
  const backend = /^backend:\n {2}url: (\S+)/m.exec(readFileSync(local, 'utf8'))![1];
  assert.deepEqual(json(file), {
    backendUrl: backend,
    storageUrl: 'http://localhost:10303/shop-public',
    authClientId: '',
    devMode: false,
  });
  // Nothing of the backend's: no secret, no database.
  assert.doesNotMatch(readFileSync(file, 'utf8'), /password|secret|db/i);
});

test("another environment: its own values, its ${…} from the variables (named when missing)", () => {
  const folder = project('helpdesk');
  const file = join(folder, 'unobase.yaml');
  set(file, ['frontend', 'config-dir'], '../dist/production');
  set(file, ['backend', 'url'], '${API_URL}');
  const missing = unobase(folder, ['frontend-config', '--env', 'production']);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /API_URL/);

  const written = unobase(folder, ['frontend-config', '--env', 'production'], { API_URL: 'https://api.helpdesk.com' });
  assert.equal(written.status, 0, written.stderr);
  const config = join(dir, 'helpdesk', 'dist', 'production', 'config.json');
  assert.ok(existsSync(config));
  assert.deepEqual(json(config), {
    backendUrl: 'https://api.helpdesk.com',
    storageUrl: '',
    authClientId: '',
    devMode: false,
  });
});

test("authClientId: empty, the backend's client (GET /api/auth/config); frontend.auth-client-id for a frontend's own", () => {
  const folder = project('partner');
  const file = join(folder, 'unobase.yaml');
  set(file, ['frontend', 'config-dir'], '../web');
  const out = join(dir, 'partner', 'web', 'config.json');
  // External mode: the backend's client reaches the frontend through GET /api/auth/config, never copied here (it would
  // go stale when the ID changes).
  set(file, ['auth', 'mode'], 'external');
  set(file, ['auth', 'external', 'client-id'], 'partner');
  assert.equal(unobase(folder, ['frontend-config']).status, 0);
  assert.equal(json(out).authClientId, '');

  // A frontend with its own client at the login server (the demo's demo-web): the setting, its ${…} from the variables.
  set(file, ['frontend', 'auth-client-id'], '${PARTNER_WEB_CLIENT}');
  const missing = unobase(folder, ['frontend-config']);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /frontend\.auth-client-id: \$\{PARTNER_WEB_CLIENT\} is not set/);
  const written = unobase(folder, ['frontend-config'], { PARTNER_WEB_CLIENT: 'partner-web' });
  assert.equal(written.status, 0, written.stderr);
  assert.equal(json(out).authClientId, 'partner-web');
});

test('devMode: UB_DEV_MODE, as the backend reads it (true or false; not set: false)', () => {
  const folder = project('notes-dev');
  set(join(folder, 'unobase.yaml'), ['frontend', 'config-dir'], '../web');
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

test('frontend-config --admin: the admin page hosted on its own, its config.json in admin-frontend.config-dir', () => {
  const folder = project('stock');
  const file = join(folder, 'unobase.yaml');
  set(file, ['admin-frontend', 'config-dir'], '../admin-page');
  set(file, ['admin-frontend', 'auth-client-id'], 'stock-admin');
  const out = join(dir, 'stock', 'admin-page', 'config.json');
  // The admin in the backend (option 1): its API there.
  let written = unobase(folder, ['frontend-config', '--admin', '--env', 'production']);
  assert.equal(written.status, 0, written.stderr);
  assert.match(written.stdout, /Wrote \.\.\/admin-page\/config\.json/);
  assert.deepEqual(json(out), {
    backendUrl: 'https://stock.example.com',
    storageUrl: '',
    authClientId: 'stock-admin',
    devMode: false,
  });
  // The admin apart (options 2 and 3): its backend's.
  set(file, ['admin-backend', 'url'], 'https://admin-api.stock.example.com');
  set(file, ['admin-backend', 'port'], '${PORT:3001}');
  written = unobase(folder, ['frontend-config', '--admin', '--env', 'production']);
  assert.equal(written.status, 0, written.stderr);
  assert.equal(json(out).backendUrl, 'https://admin-api.stock.example.com');
  // Without config-dir: the page at its backend, which serves its config.json.
  const refused = unobase(project('depot'), ['frontend-config', '--admin', '--env', 'production']);
  assert.equal(refused.status, 1);
  assert.match(
    refused.stderr,
    /admin-frontend\.config-dir is not set for production: where the admin page's config\.json goes, when it is hosted on its own/,
  );
});
