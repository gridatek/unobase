import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { environmentSettings, placeholders, type ProjectFile, readProjectFile } from '@unobase/core/settings';

const PROJECTS = resolve(import.meta.dirname, '../../../../projects');

/** The example projects, and their variables' prefix. */
const EXAMPLES = ['demo', 'shop', 'helpdesk', 'partner', 'accounts', 'react', 'angular'].map((name) => ({
  name,
  prefix: name.toUpperCase(),
  file: readProjectFile(resolve(PROJECTS, name, 'unobase', 'unobase.yaml')),
}));

const EMAIL = [
  'email.from',
  'email.smtp.host',
  'email.smtp.port',
  'email.smtp.username',
  'email.smtp.password',
  'email.smtp.security',
];
const email = (settings: Record<string, string>) => Object.fromEntries(EMAIL.map((key) => [key, settings[key] ?? '']));

/** A real SMTP server's settings, as its variables. */
const real = (prefix: string): Record<string, string> => ({
  [`${prefix}_EMAIL_FROM`]: 'Test <no-reply@real.test>',
  [`${prefix}_SMTP_HOST`]: 'smtp.real.test',
  [`${prefix}_SMTP_PORT`]: '465',
  [`${prefix}_SMTP_USERNAME`]: 'user',
  [`${prefix}_SMTP_PASSWORD`]: 'secret',
  [`${prefix}_SMTP_SECURITY`]: 'tls',
});
const REAL = {
  'email.from': 'Test <no-reply@real.test>',
  'email.smtp.host': 'smtp.real.test',
  'email.smtp.port': '465',
  'email.smtp.username': 'user',
  'email.smtp.password': 'secret',
  'email.smtp.security': 'tls',
};

test("the examples' email, local: Mailpit, or a real SMTP server when its variables are set (no file edit)", () => {
  for (const { name, prefix, file } of EXAMPLES) {
    const mailpit = email(environmentSettings(file, 'local', {}));
    assert.equal(mailpit['email.smtp.host'], 'localhost', name);
    assert.equal(mailpit['email.smtp.security'], 'none', name);
    assert.equal(mailpit['email.smtp.username'], '', name);
    assert.equal(mailpit['email.smtp.password'], '', name);
    assert.equal(mailpit['email.smtp.port'], environmentSettings(file, 'local', {})['services.mailpit-smtp'], name);
    const local = environmentSettings(file, 'local', real(prefix));
    assert.deepEqual(email(local), REAL, name);
    assert.notEqual(local['services.mailpit-smtp'], '465', `${name}: Mailpit keeps its port`);
  }
});

/** A deployment's variables: every secret its files name (the database's, auth's…) set, email's aside, then these. */
function deployment(file: ProjectFile, variables: Record<string, string>): Record<string, string> {
  const secrets = placeholders(file, 'production')
    .map((variable) => variable.name)
    .filter((name) => !/_(SMTP|EMAIL)_/.test(name));
  return { ...Object.fromEntries(secrets.map((name) => [name, 'set'])), ...variables };
}

test("the examples' email, deployed: a real SMTP server, every value from its variables", () => {
  for (const { name, prefix, file } of EXAMPLES) {
    const deployed = (variables: Record<string, string>) =>
      email(environmentSettings(file, 'production', deployment(file, variables)));
    assert.deepEqual(deployed(real(prefix)), REAL, name);
    // Its port and security have a default (587, starttls); the rest must be given.
    const { [`${prefix}_SMTP_PORT`]: _port, [`${prefix}_SMTP_SECURITY`]: _security, ...given } = real(prefix);
    const defaults = deployed(given);
    assert.deepEqual([defaults['email.smtp.port'], defaults['email.smtp.security']], ['587', 'starttls'], name);
    assert.throws(() => deployed({}), new RegExp(`\\$\\{${prefix}_SMTP_HOST\\} is not set`), name);
  }
});

const ADMIN_FRONTEND = resolve(import.meta.dirname, '../../../apps/admin-frontend');
const ADMIN_BACKEND = resolve(import.meta.dirname, '../../../apps/admin-backend');

/** The admin page's dev server forwards to this address (proxy.conf.mjs), run as `nx serve admin-frontend -c <c>`. */
async function proxyTarget(configuration: string | undefined): Promise<string> {
  if (configuration === undefined) delete process.env['NX_TASK_TARGET_CONFIGURATION'];
  else process.env['NX_TASK_TARGET_CONFIGURATION'] = configuration;
  const url = `${pathToFileURL(join(ADMIN_FRONTEND, 'proxy.conf.mjs')).href}?${configuration}`;
  const proxy = (await import(url)).default as Record<string, { target: string }>;
  return proxy['/api']!.target;
}

test("the admin page's dev server: nx serve admin-frontend -c <example>, at that project's admin (no variable)", async () => {
  const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
  const page = json(join(ADMIN_FRONTEND, 'project.json')).targets.serve.configurations;
  const backend = json(join(ADMIN_BACKEND, 'project.json')).targets.serve.configurations;
  // Not angular's: it has admin pages of its own.
  for (const { name, file } of EXAMPLES.filter((example) => example.name !== 'angular')) {
    // The page and the admin backend it starts (the same configuration), in the project's Unobase folder.
    assert.ok(page[name], `admin-frontend:serve:${name}`);
    assert.equal(backend[name]?.cwd, `projects/${name}/unobase`, `admin-backend:serve:${name}`);
    const admin = environmentSettings(file, 'local', {})['admin-backend.url'];
    assert.equal(await proxyTarget(name), admin, name);
  }
  // By default, and with Angular's own configurations: the demo's.
  assert.equal(await proxyTarget(undefined), 'http://localhost:10108');
  assert.equal(await proxyTarget('development'), 'http://localhost:10108');
});

test("the examples' local CORS: their frontend allowed by itself (frontend.url), no cors-origins written", () => {
  for (const { name } of EXAMPLES) {
    for (const file of ['unobase.yaml', 'unobase-local.yaml']) {
      const text = readFileSync(join(PROJECTS, name, 'unobase', file), 'utf8');
      assert.doesNotMatch(text, /^cors-origins:/m, `${name}/unobase/${file}`);
    }
  }
});

test("the examples with accounts of their own: no limits per address on this machine, on elsewhere", () => {
  for (const name of ['accounts', 'demo', 'react', 'angular']) {
    const local = readFileSync(join(PROJECTS, name, 'unobase', 'unobase-local.yaml'), 'utf8');
    assert.match(local, /^  rate-limit:[^\n]*\n    enabled: false\b/m, name);
    assert.match(readFileSync(join(PROJECTS, name, 'unobase', 'unobase.yaml'), 'utf8'), /^  rate-limit:[^\n]*\n    enabled: true\n    login: \d+[^\n]*\n    signup: \d+[^\n]*\n    authorize: \d+[^\n]*\n    token: \d+[^\n]*\n    userinfo: \d+/m, name);
  }
});
