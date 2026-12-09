import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';

import { environmentSettings, readProjectFile } from '@unobase/core/settings';

const PROJECTS = resolve(import.meta.dirname, '../../../../projects');

/** The example projects, and their variables' prefix. */
const EXAMPLES = ['demo', 'shop', 'helpdesk', 'partner', 'accounts'].map((name) => ({
  name,
  prefix: name.toUpperCase(),
  file: readProjectFile(resolve(PROJECTS, name, 'unobase', 'unobase.yaml')),
}));

const EMAIL = ['email.from', 'email.smtp.host', 'email.smtp.port', 'email.smtp.username', 'email.smtp.password', 'email.smtp.security'];
const email = (settings: Record<string, string>) => Object.fromEntries(EMAIL.map((key) => [key, settings[key] ?? '']));

/** A real SMTP server's settings, as its variables. */
const real = (prefix: string) => ({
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

test("the examples' email, local: Mailpit, or a real SMTP server when its variables are set (no file to change)", () => {
  for (const { name, prefix, file } of EXAMPLES) {
    const mailpit = email(environmentSettings(file, 'local', {}));
    assert.equal(mailpit['email.smtp.host'], 'localhost', name);
    assert.equal(mailpit['email.smtp.security'], 'none', name);
    assert.equal(mailpit['email.smtp.username'], '', name);
    assert.equal(mailpit['email.smtp.password'], '', name);
    assert.deepEqual(email(environmentSettings(file, 'local', real(prefix))), REAL, name);
  }
});

/** A deployment's variables: these, and every other secret set (the database's, auth's), email's aside. */
const deployment = (variables: Record<string, string>): Record<string, string> =>
  new Proxy(variables, {
    get: (given, name) =>
      typeof name !== 'string' || name in given ? given[name as string] : /_(SMTP|EMAIL)_/.test(name) ? undefined : 'set',
  });

test("the examples' email, deployed: a real SMTP server, every value from its variables", () => {
  for (const { name, prefix, file } of EXAMPLES) {
    assert.deepEqual(email(environmentSettings(file, 'production', deployment(real(prefix)))), REAL, name);
    // Its port and security have a default (587, starttls); the rest must be given.
    const { [`${prefix}_SMTP_PORT`]: _port, [`${prefix}_SMTP_SECURITY`]: _security, ...given } = real(prefix);
    const defaults = email(environmentSettings(file, 'production', deployment(given)));
    assert.deepEqual([defaults['email.smtp.port'], defaults['email.smtp.security']], ['587', 'starttls'], name);
    assert.throws(() => environmentSettings(file, 'production', deployment({})), new RegExp(`\\$\\{${prefix}_SMTP_HOST\\} is not set`), name);
  }
});
