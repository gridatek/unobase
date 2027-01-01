/**
 * `unobase backend-config` (docs/get-started/cli.md): the backend's config.yaml, one environment's settings as written
 * (`${…}` kept: the backend fills them in at startup, no secret in the file), in the backend's `config-dir` (from the
 * Unobase folder). The backend reads it (`createUnobase()`, one folder above its main script): never unobase.yaml.
 * `unobase build` (docs/get-started/cli.md): copies translations/ beside config.yaml.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';

import { parse, parseDocument } from 'yaml';

import { loadConfig, writeCustomEmail } from '@unobase/core/internal';
import { fileSettings, readEmailTemplates } from '@unobase/core/settings';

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

test("local: config.yaml in the backend's config-dir: its app's settings at the top, the others as unobase.yaml writes them", () => {
  const folder = project('shop');
  const local = join(folder, 'unobase-local.yaml');
  const doc = parseDocument(readFileSync(join(folder, 'unobase.yaml'), 'utf8'));
  doc.deleteIn(['apps', 'web', 'config-dir']);
  writeFileSync(join(folder, 'unobase.yaml'), doc.toString());
  set(local, ['apps', 'web', 'config-dir'], '');
  const none = unobase(folder, ['backend-config']);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /apps\.web\.config-dir is not set for local/);
  assert.match(none.stderr, /unobase-local\.yaml/);

  set(local, ['apps', 'web', 'config-dir'], '../backend');
  set(local, ['storage', 'allowed-types'], ['image/*', 'application/pdf']);
  const written = unobase(folder, ['backend-config']);
  assert.equal(written.status, 0, written.stderr);
  assert.match(written.stdout, /config\.yaml/);
  const text = readFileSync(join(dir, 'shop', 'backend', 'config.yaml'), 'utf8');
  assert.match(text, /^# Written by unobase backend-config/m);
  const config = parse(text);
  const ports = parse(readFileSync(local, 'utf8'));
  // As the files say, merged: unobase-local.yaml's over unobase.yaml's; numbers and lists as such.
  assert.deepEqual(Object.entries(config).slice(0, 5), [
    ['url', ports.apps.web.url],
    ['port', ports.apps.web.port],
    ['max-body-size-kb', 1024],
    ['function-timeout-seconds', 30],
    ['default-locale', 'en'],
  ]);
  // One server for the pages and the API: no other address. No apps nor name, no key of the CLI's.
  for (const key of ['frontends', 'apps', 'type', 'config-dir', 'services', 'project']) assert.equal(config[key], undefined, key);
  assert.equal(config.db.port, ports.db.port);
  assert.equal(config.db.name, 'shop');
  assert.deepEqual(config.storage['allowed-types'], ['image/*', 'application/pdf']);
  // The same folder as unobase.yaml's.
  assert.equal(config.storage.local.path, '../unobase/data/storage');
});

test("the frontends' addresses, which one is the main one, and their own clients at the login server", () => {
  const folder = project('kiosk');
  const file = join(folder, 'unobase.yaml');
  const local = join(folder, 'unobase-local.yaml');
  set(file, ['apps'], {
    dashboard: { type: 'frontend', url: '${ADMIN_URL:https://admin.example.com}', 'config-dir': '../dashboard/public', 'auth-client-id': 'kiosk-admin' },
    web: { type: 'frontend', main: true, url: 'https://app.example.com', 'auth-client-id': 'kiosk' },
    api: { type: 'backend', url: 'https://api.example.com', port: '${PORT:3000}', 'max-body-size-kb': 1024, 'function-timeout-seconds': 30, 'client-address-header': 'x-real-ip', 'config-dir': '../api' },
  });
  set(local, ['apps'], {});
  set(file, ['auth'], { mode: 'external', external: { issuer: 'https://login.example.com', audience: 'kiosk-api', 'client-id': 'kiosk', scope: 'openid email' } });
  const local_ = parseDocument(readFileSync(local, 'utf8'));
  local_.delete('auth');
  writeFileSync(local, local_.toString());
  const written = unobase(folder, ['backend-config']);
  assert.equal(written.status, 0, written.stderr);
  const out = join(folder, '..', 'api', 'config.yaml');
  const config = parse(readFileSync(out, 'utf8'));
  assert.deepEqual(Object.entries(config).slice(0, 7), [
    ['url', 'https://api.example.com'],
    ['port', '${PORT:3000}'],
    ['max-body-size-kb', 1024],
    ['function-timeout-seconds', 30],
    ['client-address-header', 'x-real-ip'],
    ['main-frontend', 'web'],
    ['frontends', { dashboard: { url: '${ADMIN_URL:https://admin.example.com}' }, web: { url: 'https://app.example.com' } }],
  ]);
  // The backend's own client isn't another.
  assert.deepEqual(config.auth.external['other-client-ids'], ['kiosk-admin']);
  // The backend reads it as written.
  assert.equal(fileSettings(out, { ADMIN_URL: 'https://team.example.com' })['frontends.dashboard.url'], 'https://team.example.com');

  set(file, ['auth'], { mode: 'default' });
  const refused = unobase(folder, ['backend-config']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /apps\.dashboard\.auth-client-id needs auth\.mode: external/);
});

test('local uploads never inherit the production bucket URL from unobase.yaml', () => {
  const folder = project('photos');
  const shared = join(folder, 'unobase.yaml');
  set(shared, ['storage', 'type'], 's3');
  set(shared, ['storage', 'public-url'], 'https://files.example.com');
  const config = () => {
    const written = unobase(folder, ['backend-config']);
    assert.equal(written.status, 0, written.stderr);
    return parse(readFileSync(join(folder, '..', 'config.yaml'), 'utf8')).storage;
  };
  const local = config();
  assert.equal(local['public-url'] ?? '', '');
  const rustfs = `${local.s3.endpoint}/${local.s3['public-bucket']}`;
  set(join(folder, 'unobase-local.yaml'), ['storage', 'public-url'], rustfs);
  assert.equal(config()['public-url'], rustfs);
});

/** The generated config and the settings the backend reads with translations/. */
function built(folder: string, env: Record<string, string> = {}) {
  for (const command of ['backend-config', 'build']) {
    const written = unobase(folder, [command]);
    assert.equal(written.status, 0, written.stderr);
  }
  return {
    config: parse(readFileSync(join(folder, '..', 'config.yaml'), 'utf8')),
    settings: (values = env) => fileSettings(join(folder, '..', 'config.yaml'), values),
  };
}

test('config.yaml combines email settings and templates, while translations/ stays reusable', () => {
  const folder = project('split');
  const file = join(folder, 'unobase.yaml');
  const { config: without } = built(folder);
  assert.equal(without['translations-dir'], undefined);
  mkdirSync(join(folder, 'emails', 'translations'), { recursive: true });
  writeFileSync(join(folder, 'emails', 'translations', 'en.json'), JSON.stringify({ home: { title: 'Welcome' } }));
  set(file, ['email', 'built-in'], { 'ub-verification': { subject: 'Hi' } });
  set(file, ['email', 'custom'], { order: { subject: 'Order', text: 'From ${SHOP:Acme}' } });
  const { config, settings } = built(folder);
  assert.deepEqual(config, {
    ...without,
    'translations-dir': 'translations',
    email: {
      ...without.email,
      'built-in': { 'ub-verification': { subject: 'Hi' } },
      custom: { order: { subject: 'Order', text: 'From ${SHOP:Acme}' } },
    },
  });
  const read = settings({ SHOP: 'The shop' });
  assert.deepEqual(
    [read['port'], read['email.built-in.ub-verification.subject'], read['email.custom.order.text'], JSON.parse(read['translations']!)],
    [String(config.port), 'Hi', 'From The shop', { en: { home: { title: 'Welcome' } } }],
  );

  set(file, ['email', 'built-in'], {});
  set(file, ['email', 'custom'], {});
  const pages = built(folder);
  assert.deepEqual(pages.config.email, without.email);
  assert.deepEqual(JSON.parse(pages.settings()['translations']!), { en: { home: { title: 'Welcome' } } });

  // Even an existing config.yaml that still names translations/ must not load stale texts.
  rmSync(join(folder, 'emails', 'translations'), { recursive: true });
  const removed = unobase(folder, ['build']);
  assert.equal(removed.status, 0, removed.stderr);
  assert.ok(!existsSync(join(folder, '..', 'translations', 'en.json')));
  const left = settings();
  assert.deepEqual(Object.keys(left).filter((key) => /^(email\.(built-in|custom)|translations)/.test(key)), []);
  assert.equal(left['port'], String(config.port));
});

test('translations alone keep their bytes and subfolders, and rebuilds remove stale locales', () => {
  const folder = project('pages');
  const source = join(folder, 'emails', 'translations');
  const out = join(folder, '..', 'translations');
  mkdirSync(join(source, 'client'), { recursive: true });
  const json = '{ "home": { "title": "Welcome" } }\n';
  writeFileSync(join(source, 'en.json'), json);
  writeFileSync(join(source, 'fr.json'), json);
  writeFileSync(join(source, 'client', 'messages.json'), '["Send"]');
  const { config, settings } = built(folder);
  assert.equal(config['translations-dir'], 'translations');
  assert.equal(readFileSync(join(out, 'en.json'), 'utf8'), json);
  assert.equal(readFileSync(join(out, 'client', 'messages.json'), 'utf8'), '["Send"]');
  rmSync(join(source, 'fr.json'));
  assert.ok(JSON.parse(settings()['translations']!).fr);
  assert.equal(unobase(folder, ['build']).status, 0);
  assert.ok(!existsSync(join(out, 'fr.json')));
  assert.deepEqual(JSON.parse(settings()['translations']!), { en: JSON.parse(json) });
});

test('a translations folder owned by the app stops the build before any output changes', () => {
  const folder = project('conflict');
  const source = join(folder, 'emails', 'translations');
  const out = join(folder, '..', 'translations');
  mkdirSync(source, { recursive: true });
  mkdirSync(out);
  writeFileSync(join(source, 'en.json'), '{}');
  writeFileSync(join(out, 'en.json'), 'keep');
  const result = unobase(folder, ['build']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /translations .*not written by unobase build/);
  assert.equal(readFileSync(join(out, 'en.json'), 'utf8'), 'keep');
  assert.ok(!existsSync(join(folder, '../build/translations')));
});

test("unobase build: unobase.yaml's own folder too, for the environments without one of theirs", () => {
  const folder = project('sharedfolder');
  mkdirSync(join(folder, 'emails', 'translations'), { recursive: true });
  writeFileSync(join(folder, 'emails', 'translations', 'en.json'), '{}');
  const file = join(folder, 'unobase.yaml');
  rmSync(join(folder, 'unobase-local.yaml'));
  set(file, ['apps', 'web', 'config-dir'], '../backend');
  set(file, ['email', 'built-in'], { 'ub-verification': { subject: 'Hi' } });
  writeFileSync(join(folder, 'unobase-production.yaml'), 'apps:\n  web:\n    config-dir: ../deploy\n');
  for (const command of ['build', 'backend-config']) assert.equal(unobase(folder, [command]).status, 0, command);
  const read = (path: string) => fileSettings(join(folder, '..', path, 'config.yaml'), { SHAREDFOLDER_DB_APP_PASSWORD: 'a', SHAREDFOLDER_AUTH_SECRET: 'b' });
  assert.equal(read('backend')['email.built-in.ub-verification.subject'], 'Hi');
  assert.ok(existsSync(join(folder, '..', 'deploy', 'translations', 'en.json')));
  // The apps written by each environment: unobase.yaml alone isn't one, so nothing to check in it.
  const doc = parseDocument(readFileSync(file, 'utf8'));
  const apps = parse(readFileSync(file, 'utf8')).apps;
  doc.delete('apps');
  writeFileSync(file, doc.toString());
  writeFileSync(join(folder, 'unobase-production.yaml'), JSON.stringify({ apps: { web: { ...apps.web, 'config-dir': '../alone' } } }));
  const alone = unobase(folder, ['build']);
  assert.deepEqual([alone.stdout.trim(), alone.stderr], ['Wrote ../alone/translations', '']);
});

test('environments in one folder, with other apps: the same content for each, which its backend reads', () => {
  const folder = project('samefolder');
  const file = join(folder, 'unobase.yaml');
  set(file, ['apps', 'web', 'config-dir'], '..');
  set(file, ['apps', 'web', 'url'], 'https://app.company.test');
  set(file, ['db', 'host'], 'db.company.test');
  set(join(folder, 'unobase-local.yaml'), ['apps'], {
    web: { main: 'true' },
    admin: { type: 'frontend', url: 'http://localhost:4300' },
  });
  const order = (app: string) => set(file, ['email', 'custom'], { order: { app, subject: 'Order', text: '{{ appUrl }}' } });
  order('web');
  const written = unobase(folder, ['build']);
  assert.equal(written.status, 0, written.stderr);
  for (const [name, frontends] of [['production', ['web']], ['local', ['web', 'admin']]] as const) {
    assert.equal(unobase(folder, ['backend-config', '--env', name]).status, 0);
    const read = fileSettings(join(folder, '..', 'config.yaml'), { SAMEFOLDER_DB_APP_PASSWORD: 'a', SAMEFOLDER_AUTH_SECRET: 'b', SAMEFOLDER_EMAIL_FROM: 'c' });
    const problems: string[] = [];
    assert.equal(readEmailTemplates(read, problems).custom['order']!.app, 'web');
    assert.deepEqual([name, problems], [name, []]);
    assert.deepEqual(frontends.map((app) => typeof read[`frontends.${app}.url`]), frontends.map(() => 'string'));
  }
  // An app that only one environment has isn't one that an email of all can open.
  order('admin');
  const refused = unobase(folder, ['build']);
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /unobase\/unobase\.yaml: email\.custom\.order\.app must be one of the frontends \(web\), got: admin/);
});

test("a variable that isn't set where the files are written: the backend fills it in, at startup", () => {
  const folder = project('laterbrand');
  set(join(folder, 'unobase.yaml'), ['email', 'built-in'], { 'ub-verification': { subject: '${LATERBRAND_MAIL_BRAND}: hi' } });
  const { config, settings } = built(folder);
  assert.equal(config.email['built-in']['ub-verification'].subject, '${LATERBRAND_MAIL_BRAND}: hi');
  assert.equal(settings({ LATERBRAND_MAIL_BRAND: 'Acme' })['email.built-in.ub-verification.subject'], 'Acme: hi');
  assert.throws(() => settings(), /LATERBRAND_MAIL_BRAND/);
  // Nor one of this machine's, for another environment's files.
  set(join(folder, 'unobase-local.yaml'), ['db', 'app-password'], '${LATERBRAND_LOCAL_PASSWORD}');
  for (const args of [['build'], ['backend-config']]) {
    const run = unobase(folder, args);
    assert.equal(run.status, 0, run.stderr);
  }
});

test('unobase build copies translations to every environment without writing config.yaml', () => {
  const folder = project('everyenv');
  const file = join(folder, 'unobase.yaml');
  const at = (path: string) => join(folder, '..', path, 'translations', 'en.json');
  mkdirSync(join(folder, 'emails', 'translations'), { recursive: true });
  const text = '{"home":{"title":"Hi"}}';
  writeFileSync(join(folder, 'emails', 'translations', 'en.json'), text);
  const written = unobase(folder, ['build']);
  assert.equal(written.status, 0, written.stderr);
  assert.deepEqual(written.stdout.trim().split('\n').sort(), ['Wrote ../build/translations', 'Wrote ../translations']);
  assert.equal(readFileSync(at('build'), 'utf8'), text);
  assert.equal(readFileSync(at('.'), 'utf8'), text);
  assert.ok(!existsSync(join(folder, '..', 'config.yaml')));
  // No environment to choose, and none has an email of its own: a value that differs is a variable.
  assert.match(unobase(folder, ['build', '--env', 'production']).stderr, /--env/);
  const staging = join(folder, 'unobase-staging.yaml');
  for (const email of ['built-in:\n    ub-verification:\n      subject: Test', 'built-in:\n    ub-verification:\n      subject:', 'custom:\n    order:\n      subject: Test']) {
    writeFileSync(staging, `email:\n  ${email}\n`);
    for (const command of ['build', 'backend-config']) {
      const refused = unobase(folder, [command]);
      assert.equal(refused.status, 1, refused.stdout);
      assert.match(refused.stderr, /unobase-staging\.yaml: email\.(built-in\.ub-verification|custom\.order)\.subject: the same in every environment: in unobase\.yaml, with a variable/);
    }
  }
  // An environment's own folder, one without a folder, then none with one.
  writeFileSync(staging, 'apps:\n  web:\n    config-dir: ../staging\n');
  assert.equal(unobase(folder, ['build']).status, 0);
  assert.equal(readFileSync(at('staging'), 'utf8'), text);
  const doc = parseDocument(readFileSync(file, 'utf8'));
  doc.deleteIn(['apps', 'web', 'config-dir']);
  writeFileSync(file, doc.toString());
  assert.deepEqual(unobase(folder, ['build']).stdout.trim().split('\n').sort(), ['Wrote ../staging/translations', 'Wrote ../translations']);
  rmSync(staging);
  set(join(folder, 'unobase-local.yaml'), ['apps', 'web', 'config-dir'], '');
  assert.match(unobase(folder, ['build']).stderr, /apps\.web\.config-dir is not set/);
});

test('one build serves local, staging and production even when staging has another main frontend', () => {
  const folder = project('parity');
  const file = join(folder, 'unobase.yaml');
  set(file, ['db', 'host'], 'db.shop.test');
  set(file, ['apps', 'web', 'url'], 'https://shop.test');
  const localUrl = parse(readFileSync(join(folder, 'unobase-local.yaml'), 'utf8')).apps.web.url;
  set(file, ['environments', 'staging', 'apps'], {
    web: { url: 'https://preview.shop.test', 'config-dir': '../staging' },
    dashboard: { type: 'frontend', main: true, url: 'https://admin.shop.test' },
  });
  set(file, ['email', 'custom', 'order'], {
    app: 'web', subject: '{{ t.subject }}', text: '{{ appUrl }}/orders/{{ id }}', 'html-file': 'order.html',
  });
  writeFileSync(join(folder, 'order.html'), '<a href="{{ appUrl }}/orders/{{ id }}">{{ t.subject }}</a>');
  mkdirSync(join(folder, 'emails', 'translations'), { recursive: true });
  const subjects = { en: 'Order', fr: 'Commande' };
  for (const [locale, subject] of Object.entries(subjects)) {
    writeFileSync(join(folder, 'emails', 'translations', `${locale}.json`), JSON.stringify({ email: { custom: { order: { subject } } } }));
  }

  const environments = [
    ['local', '..', localUrl],
    ['staging', '../staging', 'https://preview.shop.test'],
    ['production', '../build', 'https://shop.test'],
  ] as const;
  const result = unobase(folder, ['build']);
  assert.equal(result.status, 0, result.stderr);
  const text = readFileSync(join(folder, 'emails/translations/en.json'), 'utf8');
  for (const [name, dir, url] of environments) {
    const written = unobase(folder, ['backend-config', '--env', name]);
    assert.equal(written.status, 0, written.stderr);
    for (const locale of Object.keys(subjects)) {
      const file = join('translations', locale + '.json');
      assert.deepEqual(readFileSync(join(folder, dir, file)), readFileSync(join(folder, 'emails', file)), name);
    }
    const settings = fileSettings(join(folder, dir, 'config.yaml'), { PARITY_DB_APP_PASSWORD: 'test', PARITY_AUTH_SECRET: 'a'.repeat(32) });
    const config = loadConfig({ ...settings, UB_ENV: name });
    for (const [locale, subject] of [[undefined, subjects.en], ['fr-CA', subjects.fr]] as const) {
      assert.deepEqual(writeCustomEmail(config, 'buyer@shop.test', 'order', { id: 42 }, locale), {
        subject,
        text: `${url}/orders/42`,
        html: `<a href="${url}/orders/42">${subject}</a>`,
      });
    }
  }

  // A change that fails validation in staging must leave all three copies intact.
  writeFileSync(join(folder, 'emails/translations/en.json'), text.replace('Order', 'Changed'));
  set(file, ['environments', 'staging', 'default-locale'], 'de');
  const refused = unobase(folder, ['build']);
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /environments\.staging.*emails\/translations\/de\.json/);
  for (const [name, dir] of environments) assert.equal(readFileSync(join(folder, dir, 'translations/en.json'), 'utf8'), text, name);
});

test('backend-config embeds HTML from the Unobase folder and keeps multiline text', () => {
  const folder = project('letters');
  const file = join(folder, 'unobase.yaml');
  const html = '<h1>Acme</h1>\n<a href="{{ link }}">Verify</a>\n';
  mkdirSync(join(folder, 'emails'));
  writeFileSync(join(folder, 'emails', 'verify.html'), html);
  set(file, ['email', 'built-in', 'ub-verification'], {
    subject: 'Welcome',
    text: 'Hello {{ to }}\n\n{{ link }}',
    'html-file': 'emails/verify.html',
  });
  set(file, ['email', 'built-in', 'ub-email-login', 'html'], '<p>Your code</p>\n<b>{{ code }}</b>');
  const { config, settings } = built(folder);
  assert.deepEqual(config.email['built-in']['ub-verification'], { subject: 'Welcome', text: 'Hello {{ to }}\n\n{{ link }}', html });
  assert.equal(config.email['built-in']['ub-email-login'].html, '<p>Your code</p>\n<b>{{ code }}</b>');
  assert.equal(settings()['email.built-in.ub-verification.html'], html);
  const updated = '<a href="{{ link }}">Confirm</a>';
  writeFileSync(join(folder, 'emails', 'verify.html'), updated);
  assert.equal(unobase(folder, ['backend-config']).status, 0);
  assert.equal(settings()['email.built-in.ub-verification.html'], updated);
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
    set(file, ['email', 'built-in', 'ub-verification'], template);
    const result = unobase(folder, ['backend-config']);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /email.built-in.ub-verification/);
    assert.match(result.stderr, problem);
  }
  assert.ok(!existsSync(join(folder, '..', 'config.yaml')));
});

/** A shop and its dashboard, on one backend. */
function shopWithDashboard(name: string): { folder: string; file: string } {
  const folder = project(name);
  const file = join(folder, 'unobase.yaml');
  set(file, ['apps'], {
    dashboard: { type: 'frontend', url: '${ADMIN_URL:https://admin.example.com}' },
    web: { type: 'frontend', main: true, url: 'https://app.example.com' },
    api: { type: 'backend', url: 'https://api.example.com', port: 3000, 'max-body-size-kb': 1024, 'function-timeout-seconds': 30, 'config-dir': '..' },
  });
  set(join(folder, 'unobase-local.yaml'), ['apps'], {});
  mkdirSync(join(folder, 'emails'));
  return { folder, file };
}

test("the builder's own emails, with the app that each opens, and the one that an app uses in place of a built-in one", () => {
  const { folder, file } = shopWithDashboard('ownmail');
  writeFileSync(join(folder, 'emails', 'new-order.html'), '<a href="{{ appUrl }}/orders/{{ order }}">Order {{ order }}</a>\n');
  writeFileSync(join(folder, 'emails', 'admin-reset.html'), '<h1>Dashboard</h1><a href="{{ link }}">New password</a>\n');
  set(file, ['email', 'built-in'], { 'ub-password-reset': { subject: 'Your password' } });
  set(file, ['email', 'custom'], {
    'new-order': { app: 'dashboard', subject: 'Order {{ order }}', text: 'See it: {{ appUrl }}/orders/{{ order }}', 'html-file': 'emails/new-order.html' },
    'admin-reset': { overrides: 'ub-password-reset', subject: 'Dashboard password', text: 'Choose one: {{ link }}', 'html-file': 'emails/admin-reset.html' },
  });
  // Only its name: what it says is under email.
  set(file, ['apps', 'dashboard', 'emails'], { 'ub-password-reset': 'admin-reset' });
  const { config: { frontends, email } } = built(folder);
  assert.deepEqual(email['built-in'], { 'ub-password-reset': { subject: 'Your password' } });
  assert.deepEqual(email.custom, {
    'new-order': {
      app: 'dashboard',
      subject: 'Order {{ order }}',
      text: 'See it: {{ appUrl }}/orders/{{ order }}',
      html: '<a href="{{ appUrl }}/orders/{{ order }}">Order {{ order }}</a>\n',
    },
    'admin-reset': { overrides: 'ub-password-reset', subject: 'Dashboard password', text: 'Choose one: {{ link }}', html: '<h1>Dashboard</h1><a href="{{ link }}">New password</a>\n' },
  });
  assert.deepEqual(frontends, {
    web: { url: 'https://app.example.com' },
    dashboard: {
      url: '${ADMIN_URL:https://admin.example.com}',
      emails: { 'ub-password-reset': 'admin-reset' },
    },
  });
});

test("the app that an email opens, from a variable: the backend checks it, once it has its value", () => {
  const { folder, file } = shopWithDashboard('variablemail');
  set(file, ['email', 'custom'], { order: { app: '${MAIL_APP:dashboard}', subject: 'Order', text: '{{ appUrl }}' } });
  const { config, settings } = built(folder);
  assert.equal(config.email.custom.order.app, '${MAIL_APP:dashboard}');
  for (const [env, app, wrong] of [
    [{}, 'dashboard', []],
    [{ MAIL_APP: 'web' }, 'web', []],
    [{ MAIL_APP: 'dashbord' }, 'dashbord', ['email.custom.order.app must be one of the frontends (web, dashboard), got: dashbord']],
  ] as const) {
    const problems: string[] = [];
    assert.equal(readEmailTemplates(settings(env), problems).custom['order']!.app, app);
    assert.deepEqual(problems.map((problem) => problem.replace('dashboard, web', 'web, dashboard')), wrong);
  }
});

test('the email that an app uses, from a variable: the backend checks it, once it has its value', () => {
  const { folder, file } = shopWithDashboard('variableemails');
  set(file, ['email', 'custom'], { reset: { overrides: 'ub-password-reset', subject: 'Reset', text: '{{ link }}' }, order: { subject: 'Order', text: '{{ order }}' } });
  set(file, ['apps', 'dashboard', 'emails'], { 'ub-password-reset': '${RESET_EMAIL:reset}' });
  const { config, settings } = built(folder);
  assert.equal(config.frontends.dashboard.emails['ub-password-reset'], '${RESET_EMAIL:reset}');
  for (const [env, wrong] of [
    [{}, []],
    [{ RESET_EMAIL: 'rest' }, ['frontends.dashboard.emails.ub-password-reset: no "rest" in email.custom (reset, order)']],
    [{ RESET_EMAIL: 'order' }, ['frontends.dashboard.emails.ub-password-reset: email.custom.order must have overrides: ub-password-reset']],
  ] as const) {
    const problems: string[] = [];
    readEmailTemplates(settings(env), problems);
    assert.deepEqual(problems, wrong);
  }
});

test('one server for the pages and the API: an email may say that app, which the backend then knows by its name', () => {
  const folder = project('oneservermail');
  const file = join(folder, 'unobase.yaml');
  const run = (app: string) => {
    set(file, ['email', 'custom'], { order: { app, subject: 'Order', text: '{{ appUrl }}' } });
    return unobase(folder, ['build']);
  };
  const [server] = Object.keys(parse(readFileSync(file, 'utf8')).apps);
  const refused = run('missing');
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, new RegExp(`email\\.custom\\.order\\.app must be one of the frontends \\(${server}\\), got: missing`));
  // From a variable: the backend checks its value, as with several apps.
  for (const [app, value, wrong] of [
    [server!, server, []],
    ['${MAIL_APP:missing}', 'missing', [`email.custom.order.app must be one of the frontends (${server}), got: missing`]],
  ] as const) {
    assert.equal(run(app).status, 0, app);
    const { config, settings } = built(folder);
    assert.equal(config.email.custom.order.app, app);
    assert.deepEqual(config.frontends, { [server!]: { url: config.url } });
    const problems: string[] = [];
    assert.equal(readEmailTemplates(settings(), problems).custom['order']!.app, value);
    assert.deepEqual(problems, wrong);
  }
  // No email says it: no name in config.yaml.
  set(file, ['email', 'custom'], { order: { subject: 'Order', text: '{{ appUrl }}' } });
  assert.equal(built(folder).config.frontends, undefined);
  // Nor does the app say an email, until it does.
  set(file, ['email', 'custom', 'order', 'overrides'], 'ub-password-reset');
  set(file, ['apps', server!, 'emails'], { 'ub-password-reset': 'order' });
  const { config } = built(folder);
  assert.deepEqual(config.frontends, { [server!]: { url: config.url, emails: { 'ub-password-reset': 'order' } } });
});

test('a name that every JavaScript object has is a name as any other: of an email, of an app', () => {
  const { folder, file } = shopWithDashboard('constructormail');
  const own = { overrides: 'ub-password-reset', subject: 'Hi', text: 'Hello' };
  const emails = { 'ub-password-reset': 'constructor' };
  set(file, ['email', 'custom'], { constructor: own });
  set(file, ['apps', 'constructor'], { type: 'frontend', url: 'https://build.example.com', emails });
  const { config: { frontends, email }, settings } = built(folder);
  assert.deepEqual(email.custom, { constructor: own });
  assert.deepEqual(frontends['constructor'], { url: 'https://build.example.com', emails });
  // As the backend reads it.
  const problems: string[] = [];
  const { apps, custom } = readEmailTemplates(settings(), problems);
  assert.deepEqual([problems, Object.keys(custom), Object.entries(apps)], [[], ['constructor'], [['constructor', emails]]]);
});

test("the builder's own emails and those an app uses: what is wrong is named", () => {
  const { folder, file } = shopWithDashboard('wrongmail');
  const own = { subject: 'Order', text: 'Order {{ order }}' };
  const refused = (custom: object, dashboard: object, problem: RegExp, builtIn = {}) => {
    set(file, ['email', 'custom'], custom);
    set(file, ['email', 'built-in'], builtIn);
    set(file, ['apps', 'dashboard', 'emails'], dashboard);
    const { status, stderr } = unobase(folder, ['build']);
    assert.equal(status, 1, String(problem));
    assert.match(stderr, problem);
  };
  // No built-in one to complete it. Unobase's have theirs, and only its names.
  refused({ 'password-reset': { subject: 'Hi' } }, {}, /email\.custom\.password-reset\.text is required: only the built-in emails, in email\.built-in, have a default one/);
  // The app that it opens has pages: one of the frontends.
  for (const app of ['dashbord', 'api', 'constructor']) {
    refused({ 'new-order': { ...own, app } }, {}, new RegExp(`email\\.custom\\.new-order\\.app must be one of the frontends \\(dashboard, web\\), got: ${app}`));
  }
  refused({ 'new-order': { app: 'dashboard' } }, {}, /email\.custom\.new-order\.subject is required/);
  refused({ 'new-order': { ...own, text: '{{ order' } }, {}, /email\.custom\.new-order\.text: invalid email template/);
  refused({ 'new-order': { ...own, body: 'Hi' } }, {}, /email\.custom\.new-order\.body: unknown setting \(email\.custom\.new-order: overrides, app, subject, text, html, html-file\)/);
  // Too long whatever its values are.
  refused({ 'new-order': { ...own, subject: `${'a'.repeat(999)}{{ order }}` } }, {}, /email\.custom\.new-order\.subject must be a single line of 1 to 998 characters/);
  refused({ NewOrder: own }, {}, /email\.custom\.NewOrder: .*lowercase letters, digits and dashes/);
  // A notice is the same for every app; the builder's own emails say their app themselves.
  for (const name of ['ub-password-changed', 'new-order']) {
    refused({ 'new-order': own }, { [name]: 'new-order' }, new RegExp(`apps\\.dashboard\\.emails\\.${name}: unknown setting \\(apps\\.dashboard\\.emails: ub-verification, ub-password-reset, ub-email-login, ub-account-exists, ub-email-change\\)`));
  }
  // The names in ub- are Unobase's, in email.built-in.
  refused({ 'ub-welcome': own }, {}, /email\.custom\.ub-welcome: a name of yours doesn't start with ub-: Unobase's do, in email\.built-in$/m);
  refused({}, {}, /email\.built-in\.password-reset: unknown setting \(email\.built-in: ub-verification, ub-password-reset, /, { 'password-reset': { subject: 'Hi' } });
  // An app gives a name, of an email that is there and overrides this one.
  refused({ 'new-order': own }, { 'ub-password-reset': 'admin-reset' }, /apps\.dashboard\.emails\.ub-password-reset: no "admin-reset" in email\.custom \(new-order\)/);
  refused({}, { 'ub-password-reset': 'constructor' }, /apps\.dashboard\.emails\.ub-password-reset: no "constructor" in email\.custom \(none\)/);
  const used = { 'ub-password-reset': 'admin-reset' };
  const overrides = (name: string, more = {}) => ({ 'admin-reset': { overrides: name, subject: 'Hi', text: '{{ link }}', ...more } });
  refused({ 'admin-reset': { subject: 'Hi', text: '{{ link }}' } }, used, /apps\.dashboard\.emails\.ub-password-reset: email\.custom\.admin-reset must have overrides: ub-password-reset$/m);
  refused(overrides('ub-verification'), used, /apps\.dashboard\.emails\.ub-password-reset: email\.custom\.admin-reset must have overrides: ub-password-reset, got: ub-verification/);
  // An override, used or not: one of those a user asks for, with what it has, which opens the app that asks.
  for (const name of ['ub-password-changed', 'new-order', 'constructor']) {
    refused(overrides(name), {}, new RegExp(`email\\.custom\\.admin-reset\\.overrides must be one of ub-verification, ub-password-reset, ub-email-login, ub-account-exists, ub-email-change, got: ${name}`));
  }
  refused({ reset: { overrides: 'ub-password-changed' } }, {}, /email\.custom\.reset\.subject is required[^]*email\.custom\.reset\.text is required[^]*email\.custom\.reset\.overrides must be one of/);
  refused(overrides('ub-password-reset', { html: '{{ link }} {{ code }}' }), {}, /email\.custom\.admin-reset needs "code", which ub-password-reset doesn't have \(to, link, appUrl\)/);
  refused(overrides('ub-password-reset', { app: 'dashboard' }), {}, /email\.custom\.admin-reset\.app: not with overrides, it opens the app that asks/);
  refused({}, { 'ub-password-reset': { subject: 'Hi' } }, /apps\.dashboard\.emails\.ub-password-reset: a value, not a map/);
});

/** A translation file with the texts of built-in emails, where unobase.yaml has their templates. */
const builtIn = (emails: object) => ({ email: { 'built-in': emails } });

test('unobase build copies translations/ unchanged, including regional overrides', () => {
  const folder = project('letters-fr');
  const text = (file: string, texts: object) => writeFileSync(join(folder, 'emails', 'translations', file), JSON.stringify(texts));
  mkdirSync(join(folder, 'emails', 'translations'), { recursive: true });
  text('en.json', builtIn({ 'ub-verification': { subject: 'Confirm', button: 'Yes: ${NOT_A_VARIABLE}' } }));
  text('fr.json', builtIn({ 'ub-verification': { subject: 'Confirmez', button: 'Oui' } }));
  text('fr-CA.json', builtIn({ 'ub-verification': { button: 'Certain' } }));
  writeFileSync(join(folder, 'emails', 'translations', 'README.md'), 'For the translators');
  set(join(folder, 'unobase.yaml'), ['email', 'built-in', 'ub-verification'], {
    subject: '{{ t.subject }}',
    text: '{{ t.button }} {{ link }}',
    html: '<a lang="{{ locale }}" href="{{ link }}">{{ t.button }}</a>',
  });
  const settings = built(folder).settings();
  assert.equal(settings['default-locale'], 'en');
  assert.deepEqual(JSON.parse(settings['translations']!), {
    en: builtIn({ 'ub-verification': { subject: 'Confirm', button: 'Yes: ${NOT_A_VARIABLE}' } }),
    fr: builtIn({ 'ub-verification': { subject: 'Confirmez', button: 'Oui' } }),
    'fr-CA': builtIn({ 'ub-verification': { button: 'Certain' } }),
  });
});

test('unobase build refuses a missing text, a file that is no locale, and an email in two languages', () => {
  const folder = project('badletters');
  const file = join(folder, 'unobase.yaml');
  const translations = join(folder, 'emails', 'translations');
  const template = { subject: '{{ t.subject }}', text: '{{ t.button }} {{ link }}' };
  const french = { subject: 'Confirmez', button: 'Oui' };
  const en = builtIn({ 'ub-verification': { subject: 'Confirm', button: 'Yes' } });
  const fr = builtIn({ 'ub-verification': french });
  const refused = (problem: RegExp, files: Record<string, unknown>, verification: object = template, locale = 'en') => {
    rmSync(translations, { recursive: true, force: true });
    mkdirSync(translations, { recursive: true });
    for (const [name, texts] of Object.entries(files)) {
      writeFileSync(join(translations, name), typeof texts === 'string' ? texts : JSON.stringify(texts));
    }
    set(file, ['email', 'built-in', 'ub-verification'], verification);
    set(file, ['default-locale'], locale);
    const result = unobase(folder, ['build']);
    assert.equal(result.status, 1, `${problem}: ${result.stdout}`);
    assert.match(result.stderr, problem);
    // Each problem once.
    const lines = result.stderr.trim().split('\n').map((line) => line.trim());
    assert.deepEqual(lines, [...new Set(lines)]);
    assert.ok((result.stderr.match(/verification\.button is missing/g) ?? []).length <= 1, result.stderr);
  };
  refused(/emails\/translations\/fr\.json: email\.built-in\.ub-verification\.button is missing/, { 'en.json': en, 'fr.json': builtIn({ 'ub-verification': { subject: 'Confirmez' } }) });
  // Each kind of email has its place, as in unobase.yaml.
  for (const email of ['Hi', { 'ub-verification': french }, { 'built-in': 'Hi' }]) {
    refused(/emails\/translations\/fr\.json: email.* email\.built-in \(Unobase's\) or email\.custom \(yours\)/, { 'en.json': en, 'fr.json': { email } });
  }
  // The backend's own pages: Unobase doesn't see which texts they use, so each file has them all.
  const home = { home: { title: 'Welcome' } };
  refused(/emails\/translations\/fr\.json: home\.title is missing/, { 'en.json': { ...en, ...home }, 'fr.json': fr });
  refused(/emails\/translations\/en\.json: home\.title is missing/, { 'en.json': en, 'fr.json': { ...fr, ...home } });
  refused(/emails\/translations\/en\.json: home\.locale .*another name/, { 'en.json': { ...en, home: { locale: 'Language' } }, 'fr.json': fr });
  refused(/emails\/translations\/fr\.json: email\.built-in\.ub-verification\.subject.*one line/, { 'en.json': en, 'fr.json': builtIn({ 'ub-verification': { ...french, subject: 'a\nb' } }) });
  refused(/emails\/translations\/fr\.json: email\.built-in\.ub-verification\.button: unknown variable "code"/, { 'en.json': en, 'fr.json': builtIn({ 'ub-verification': { ...french, button: '{{ code }}' } }) });
  refused(/emails\/translations\/fr\.json: email\.built-in\.ub-verification\.button must be a text/, { 'en.json': en, 'fr.json': builtIn({ 'ub-verification': { ...french, button: ['Oui'] } }) });
  refused(/emails\/translations\/fr\.json: .*JSON/, { 'en.json': en, 'fr.json': '{ "verification": ' });
  refused(/emails\/translations\/fr_FR\.json: .*fr-CA\.json/, { 'en.json': en, 'fr_FR.json': fr });
  // The built-in text and subject are in English.
  refused(/email\.built-in\.ub-verification\.text/, { 'en.json': en, 'fr.json': fr }, { subject: '{{ t.subject }}', html: '{{ t.button }}' });
  refused(/email\.built-in\.ub-verification\.subject/, { 'en.json': en, 'fr.json': fr }, { text: '{{ t.button }}' });
  refused(/default-locale is required/, { 'en.json': en, 'fr.json': fr }, template, '');
  refused(/default-locale.*emails\/translations\/de\.json/, { 'en.json': en, 'fr.json': fr }, template, 'de');
  refused(/default-locale must be a locale.*fr_FR/, { 'en.json': en, 'fr.json': fr }, template, 'fr_FR');
  refused(/email\.built-in\.ub-verification\.subject.*emails\/translations\//, {});
  // Names that every JavaScript object has: missing as any other.
  for (const name of ['constructor', '__proto__']) {
    const missing = (text: string) => new RegExp(`emails/translations/fr\\.json: ${RegExp.escape(text)} is missing`);
    refused(missing(`home.${name}`), { 'en.json': { ...en, home: { title: 'Hi', [name]: 'A' } }, 'fr.json': { ...fr, home: { title: 'Salut' } } });
    refused(missing(`${name}.title`), { 'en.json': { ...en, [name]: { title: 'A' } }, 'fr.json': fr });
    refused(missing(`email.built-in.ub-verification.${name}`), { 'en.json': en, 'fr.json': fr }, { ...template, text: `{{ t.${name} }}` });
  }
});

test("unobase build measures an email's subject with its texts in it, in each locale", () => {
  const folder = project('longletters');
  mkdirSync(join(folder, 'emails', 'translations'), { recursive: true });
  const run = (subject: string, french: string) => {
    const texts = { 'en.json': { subject: 'Hi' }, 'fr.json': { subject: french }, 'fr-CA.json': {} };
    for (const [file, verification] of Object.entries(texts)) {
      writeFileSync(join(folder, 'emails', 'translations', file), JSON.stringify(builtIn({ 'ub-verification': verification })));
    }
    set(join(folder, 'unobase.yaml'), ['email', 'built-in', 'ub-verification'], { subject, text: '{{ link }}' });
    return unobase(folder, ['build']);
  };
  const long = run('Acme: {{ t.subject }}', 'é'.repeat(993));
  assert.equal(long.status, 1, long.stdout);
  assert.match(long.stderr, /email\.built-in\.ub-verification\.subject .*998 characters.* fr-CA, fr$/m);
  for (const [subject, french] of [['Acme: {{ t.subject }}', 'é'.repeat(992)], [`${'a'.repeat(996)}{{ t.subject }}`, 'Hé']] as const) {
    const fits = run(subject, french);
    assert.equal(fits.status, 0, fits.stderr);
  }
});

test("a subject of the builder's own email: its values aren't measured before they are known, in it or in its texts", () => {
  const folder = project('longvalues');
  mkdirSync(join(folder, 'emails', 'translations'), { recursive: true });
  const run = (subject: string, french: string, english = 'Hi') => {
    for (const [locale, text] of [['en', english], ['fr', french]] as const) {
      writeFileSync(join(folder, 'emails', 'translations', `${locale}.json`), JSON.stringify({ email: { custom: { order: { subject: text } } } }));
    }
    set(join(folder, 'unobase.yaml'), ['email', 'custom'], { order: { subject, text: 'Hello' } });
    return unobase(folder, ['build']);
  };
  const fits = 'é'.repeat(992);
  // 998 characters with an empty value, more as the placeholder is written; in the last one, the texts are only a value.
  for (const [subject, french, english] of [
    ['Acme: {{ t.subject }}{{ customer }}', fits],
    ['Acme: {{ t.subject }}', `${fits}{{ customer }}`],
    [`${'a'.repeat(998)}{{ t.subject }}`, '{{ customer }}', '{{ customer }}'],
  ] as const) {
    const written = run(subject, french, english);
    assert.equal(written.status, 0, written.stderr);
  }
  const long = run('Acme: {{ t.subject }}{{ customer }}', `${fits}é`);
  assert.equal(long.status, 1, long.stdout);
  assert.match(long.stderr, /email\.custom\.order\.subject .*998 characters.* fr$/m);
});

test("another environment: its ${…} kept for the backend to fill in; the UB_ENV it starts with said", () => {
  const folder = project('helpdesk');
  set(join(folder, 'unobase.yaml'), ['apps', 'web', 'url'], 'https://helpdesk.test');
  set(join(folder, 'unobase.yaml'), ['db', 'host'], 'db.helpdesk.test');
  set(join(folder, 'unobase.yaml'), ['storage', 'public-url'], 'https://files.helpdesk.test');
  set(join(folder, 'unobase.yaml'), ['apps', 'web', 'config-dir'], '../deploy');
  const written = unobase(folder, ['backend-config', '--env', 'production']);
  assert.equal(written.status, 0, written.stderr);
  const text = readFileSync(join(dir, 'helpdesk', 'deploy', 'config.yaml'), 'utf8');
  assert.match(text, /UB_ENV=production/);
  const config = parse(text);
  assert.equal(config.auth.secret, '${HELPDESK_AUTH_SECRET}');
  assert.match(config.db['app-password'], /^\$\{HELPDESK_DB_APP_PASSWORD\}$/);
  assert.equal(config.db.host, 'db.helpdesk.test');
  assert.equal(config.storage['public-url'], 'https://files.helpdesk.test');
});

test('backend-config preserves mixed-case booleans and refuses typos', () => {
  const folder = project('flags');
  const local = join(folder, 'unobase-local.yaml');
  set(local, ['storage', 's3', 'path-style'], 'True');
  const written = unobase(folder, ['backend-config']);
  assert.equal(written.status, 0, written.stderr);
  const out = join(folder, '../config.yaml');
  assert.equal(fileSettings(out, {})['storage.s3.path-style'], 'true');
  set(local, ['storage', 's3', 'path-style'], 'typo');
  const refused = unobase(folder, ['backend-config']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /storage.s3.path-style must be true or false/);
  assert.equal(fileSettings(out, {})['storage.s3.path-style'], 'true');
});

test('a text that the backend\'s copy of translations/ misses: its error says to run unobase build', () => {
  const folder = project('oldcopy');
  const file = join(folder, 'unobase.yaml');
  const texts = (values: object) => writeFileSync(join(folder, 'emails', 'translations', 'en.json'), JSON.stringify(builtIn({ 'ub-verification': values })));
  const template = (text: string) => set(file, ['email', 'built-in'], { 'ub-verification': { subject: '{{ t.subject }}', text } });
  const start = () => loadConfig({ ...fileSettings(join(folder, '..', 'config.yaml'), { OLDCOPY_DB_APP_PASSWORD: 'test', OLDCOPY_AUTH_SECRET: 'a'.repeat(32) }), UB_ENV: 'local' });
  const copy = /run npx unobase build in the Unobase folder/;
  mkdirSync(join(folder, 'emails', 'translations'), { recursive: true });
  template('{{ link }}');
  texts({ subject: 'Confirm' });
  built(folder);
  start();

  // A new text, in the template and in its file: only the template reaches the backend.
  template('{{ t.intro }} {{ link }}');
  texts({ subject: 'Confirm', intro: 'Hello' });
  assert.equal(unobase(folder, ['backend-config']).status, 0);
  assert.throws(start, (error: Error) => /emails\/translations\/en\.json: email\.built-in\.ub-verification\.intro is missing/.test(error.message) && copy.test(error.message));
  assert.equal(unobase(folder, ['build']).status, 0);
  start();

  // Missing in the builder's own file: the command that says so has no copy to update.
  texts({ subject: 'Confirm' });
  const refused = unobase(folder, ['build']);
  assert.match(refused.stderr, /email\.built-in\.ub-verification\.intro is missing/);
  assert.doesNotMatch(refused.stderr, copy);
});
