/**
 * `unobase backend-config` (docs/get-started/cli.md): the backend's config.yaml, one environment's settings as written
 * (`${…}` kept: the backend fills them in at startup, no secret in the file), in `backend.config-dir` (from the
 * Unobase folder). The backend reads it (`createUnobase()`, one folder above its main script): never unobase.yaml.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';

import { parse, parseDocument } from 'yaml';

import { fileSettings } from '@unobase/core/settings';

import { adminConfig } from '../src/backend-config.ts';
import { findProject } from '../src/project.ts';

const main = resolve(import.meta.dirname, '../src/main.ts');
const dir = mkdtempSync(join(tmpdir(), 'backend-config-'));
after(() => rmSync(dir, { recursive: true, force: true }));

function unobase(cwd: string, args: string[]) {
  return spawnSync(process.execPath, [main, ...args], { cwd, encoding: 'utf8' });
}

function set(file: string, path: string[], value: unknown): void {
  const doc = parseDocument(readFileSync(file, 'utf8'));
  doc.setIn(path, value);
  writeFileSync(file, doc.toString());
}

function project(name: string): string {
  const folder = join(dir, name, 'unobase');
  mkdirSync(folder, { recursive: true });
  const init = unobase(folder, ['init', '--name', name]);
  assert.equal(init.status, 0, init.stderr);
  return folder;
}

test('init writes the backend section: its URL and its config folder, in unobase.yaml', () => {
  const folder = project('notes');
  for (const file of ['unobase.yaml', 'unobase-local.yaml']) {
    const text = readFileSync(join(folder, file), 'utf8');
    assert.match(text, /^backend:\n {2}url: /m, file);
    assert.doesNotMatch(text, /^backend-url:/m, file);
  }
  // The project's folder, every environment's (another one sets its own), not this machine's. A value: the backend
  // reads only the config.yaml backend-config writes there.
  assert.match(readFileSync(join(folder, 'unobase.yaml'), 'utf8'), /^backend:\n {2}url: .*\n {2}port: \$\{PORT:3000\} .*\n {2}max-body-size-kb: 1024 .*\n {2}config-dir: \.\.\/backend +#/m);
  assert.doesNotMatch(readFileSync(join(folder, 'unobase-local.yaml'), 'utf8'), /config-dir/);
});

test("local: config.yaml in backend.config-dir, the environment's settings, as unobase.yaml writes them", () => {
  const folder = project('shop');
  const local = join(folder, 'unobase-local.yaml');
  const doc = parseDocument(readFileSync(join(folder, 'unobase.yaml'), 'utf8'));
  doc.deleteIn(['backend', 'config-dir']);
  writeFileSync(join(folder, 'unobase.yaml'), doc.toString());
  const none = unobase(folder, ['backend-config']);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /backend\.config-dir/);
  assert.match(none.stderr, /unobase-local\.yaml/);

  set(local, ['backend', 'config-dir'], '../backend');
  set(local, ['frontend', 'config-dir'], '../frontend/public');
  set(local, ['frontend', 'auth-client-id'], 'shop-web');
  set(local, ['cors-origins'], ['https://other.example.com', 'https://more.example.com']);
  const written = unobase(folder, ['backend-config']);
  assert.equal(written.status, 0, written.stderr);
  assert.match(written.stdout, /config\.yaml/);
  const text = readFileSync(join(dir, 'shop', 'backend', 'config.yaml'), 'utf8');
  assert.match(text, /^# Written by unobase backend-config/m);
  const config = parse(text);
  const ports = parse(readFileSync(local, 'utf8'));
  // As the files say, merged: unobase-local.yaml's over unobase.yaml's; numbers and lists as such.
  assert.equal(config.backend.port, ports.backend.port);
  assert.equal(config.db.port, ports.db.port);
  assert.equal(config.db.name, 'shop');
  assert.equal(config.backend.url, ports.backend.url);
  assert.deepEqual(config['cors-origins'], ['https://other.example.com', 'https://more.example.com']);
  // The CLI's own keys aren't the backend's; the storage folder stays the Unobase folder's.
  assert.equal(config.backend['config-dir'], undefined);
  assert.equal(config.frontend['config-dir'], undefined);
  // The frontend's own (config.json's): not the backend's.
  assert.equal(config.frontend['auth-client-id'], undefined);
  assert.equal(config.frontend.url, ports.frontend.url);
  assert.equal(config.storage.local.path, '../unobase/data/storage');
  assert.equal(config.services, undefined);
  assert.equal(config.project, undefined);
});

test('backend-config embeds HTML from the Unobase folder and keeps multiline text and environment overrides', () => {
  const folder = project('letters');
  const file = join(folder, 'unobase.yaml');
  const html = '<h1>Acme</h1>\n<a href="{{ link }}">Verify</a>\n';
  mkdirSync(join(folder, 'emails'));
  writeFileSync(join(folder, 'emails', 'verify.html'), html);
  set(file, ['email', 'templates', 'verification'], {
    subject: 'Welcome',
    text: 'Hello {{ to }}\n\n{{ link }}',
    'html-file': 'emails/verify.html',
  });
  set(join(folder, 'unobase-local.yaml'), ['email', 'templates', 'verification', 'subject'], 'Preview');
  set(file, ['email', 'templates', 'email-login', 'html'], '<p>Your code</p>\n<b>{{ code }}</b>');
  const written = unobase(folder, ['backend-config']);
  assert.equal(written.status, 0, written.stderr);
  const out = join(folder, '..', 'backend', 'config.yaml');
  const config = parse(readFileSync(out, 'utf8'));
  assert.deepEqual(config.email.templates.verification, { subject: 'Preview', text: 'Hello {{ to }}\n\n{{ link }}', html });
  assert.equal(config.email.templates['email-login'].html, '<p>Your code</p>\n<b>{{ code }}</b>');
  assert.equal(fileSettings(out, {})['email.templates.verification.html'], html);
});

test('backend-config refuses missing, conflicting or out-of-project HTML before writing config.yaml', () => {
  const folder = project('invalidmail');
  const file = join(folder, 'unobase.yaml');
  writeFileSync(join(folder, '..', 'outside.html'), 'outside');
  writeFileSync(join(folder, 'verify.html'), '<p>${SOME_SECRET}</p>');
  for (const [template, problem] of [
    [{ 'html-file': 'verify.html' }, /environment references/],
    [{ html: '<a href="{{lnik}}">Verify</a>' }, /unknown variable "lnik"/],
    [{ 'html-file': 'missing.html' }, /missing.html/],
    [{ 'html-file': '../outside.html' }, /Unobase folder/],
    [{ 'html-file': 'unobase.yaml' }, /\.html/],
    [{ 'html-file': 'verify.html', html: '<b>Hi</b>' }, /html-file.*html/],
  ] as const) {
    set(file, ['email', 'templates', 'verification'], template);
    const result = unobase(folder, ['backend-config']);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /email.templates.verification/);
    assert.match(result.stderr, problem);
  }
});

test("another environment: its ${…} kept for the backend to fill in; the UB_ENV it starts with said", () => {
  const folder = project('helpdesk');
  set(join(folder, 'unobase.yaml'), ['backend', 'config-dir'], '../deploy');
  const written = unobase(folder, ['backend-config', '--env', 'production']);
  assert.equal(written.status, 0, written.stderr);
  const text = readFileSync(join(dir, 'helpdesk', 'deploy', 'config.yaml'), 'utf8');
  assert.match(text, /UB_ENV=production/);
  const config = parse(text);
  assert.equal(config.auth.secret, '${HELPDESK_AUTH_SECRET}');
  assert.match(config.db['app-password'], /^\$\{HELPDESK_DB_APP_PASSWORD\}$/);
  assert.equal(config.db.host, 'db.example.com');
});

test("unobase admin's file: the admin backend's config.yaml in data/admin/, its URL and port admin-backend's", () => {
  const folder = project('crm');
  // No backend.config-dir needed: the admin backend is the framework's, its file the CLI's.
  const doc = parseDocument(readFileSync(join(folder, 'unobase.yaml'), 'utf8'));
  doc.deleteIn(['backend', 'config-dir']);
  writeFileSync(join(folder, 'unobase.yaml'), doc.toString());
  const out = adminConfig(findProject(join(dir, 'crm', 'unobase')));
  assert.equal(out, join(folder, 'data', 'admin', 'config.yaml'));
  const config = parse(readFileSync(out, 'utf8'));
  const local = parse(readFileSync(join(folder, 'unobase-local.yaml'), 'utf8'));
  // Its own address: the admin backend's, in place of the project backend's.
  assert.equal(config.backend.port, local['admin-backend'].port);
  assert.equal(config.backend.url, local['admin-backend'].url);
  assert.equal(config['admin-backend'], undefined);
  assert.equal(config.db.port, local.db.port);
  assert.equal(config.services, undefined);
  // Its storage folder: the project's, from data/admin/.
  assert.equal(config.storage.local.path, '../storage');
});

test('backend-config --admin: the admin backend\'s config.yaml (option 3, a backend of its own), in admin-backend.config-dir', () => {
  const folder = project('billing');
  const file = join(folder, 'unobase.yaml');
  // Deployed: the admin apart, on its own address.
  set(file, ['admin-backend'], { url: 'https://admin.billing.example.com', port: '${PORT:3001}', 'config-dir': '../admin-backend' });
  const written = unobase(folder, ['backend-config', '--admin', '--env', 'production']);
  assert.equal(written.status, 0, written.stderr);
  assert.match(written.stdout, /Wrote \.\.\/admin-backend\/config\.yaml/);
  const config = parse(readFileSync(join(dir, 'billing', 'admin-backend', 'config.yaml'), 'utf8'));
  assert.deepEqual(config.backend, { url: 'https://admin.billing.example.com', port: '${PORT:3001}', 'max-body-size-kb': 1024 });
  assert.equal(config['admin-backend'], undefined);
  // The project's settings otherwise: its database, its auth.
  assert.equal(config.auth.secret, '${BILLING_AUTH_SECRET}');
  assert.equal(config.db.host, 'db.example.com');
  // The project backend's own file knows nothing of the admin's section.
  assert.equal(unobase(folder, ['backend-config', '--env', 'production']).status, 0);
  const own = parse(readFileSync(join(dir, 'billing', 'backend', 'config.yaml'), 'utf8'));
  assert.equal(own['admin-backend'], undefined);
  assert.equal(own.backend.port, '${PORT:3000}');
});

test('backend-config --admin: without admin-backend, refused: the admin is in the backend (its admin feature), or nowhere', () => {
  const folder = project('wiki');
  const refused = unobase(folder, ['backend-config', '--admin', '--env', 'production']);
  assert.equal(refused.status, 1);
  assert.match(
    refused.stderr,
    /admin-backend\.url is not set for production: where the admin runs apart from the backend\. In unobase\/unobase\.yaml:\n {2}admin-backend:\n {4}url: https:\/\/admin\.example\.com\n {4}port: \$\{PORT:3001\}\n/,
  );
});
