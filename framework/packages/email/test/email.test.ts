import assert from 'node:assert/strict';
import { once } from 'node:events';
import { type AddressInfo, createServer, Socket } from 'node:net';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { loadConfig } from '@unobase/core/internal';
import { TEST_SETTINGS } from '@unobase/testing/settings';
import type { Job } from '@unobase/jobs';

import { createMailer, type EmailMessage, sendEmailHandler } from '../src/mailer.ts';

test('the startup log says where emails go: the SMTP server and its security, or the log', () => {
  const smtp = { host: 'smtp.example.com', port: 587, username: '', password: '', security: 'starttls' as const };
  const description = (host: string) =>
    createMailer({ from: 'no-reply@localhost', smtp: { ...smtp, host } }).description;
  assert.equal(description('smtp.example.com'), 'smtp (smtp.example.com:587, starttls)');
  assert.equal(description(''), 'log (no email.smtp.host)');
});

const message = { to: 'ana@example.com', subject: 'Confirm', text: 'Default text' };

test('a mail server that does not answer is given up after 20 s: the other jobs need its place', { timeout: 10_000 }, async (t) => {
  const silent = createServer().listen(0, '127.0.0.1');
  t.after(() => silent.close());
  await once(silent, 'listening');
  const silence = t.mock.method(Socket.prototype, 'setTimeout');
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const { port } = silent.address() as AddressInfo;
  const failed = assert.rejects(
    createMailer({
      from: 'no-reply@example.com',
      smtp: { host: '127.0.0.1', port, username: '', password: '', security: 'none' },
    }).send(message),
    /Greeting never received/,
  );
  const [socket] = (await once(silent, 'connection')) as [Socket];
  t.after(() => socket.destroy());
  // Connected: from then on, a minute without a word ends it too.
  while (!silence.mock.calls.some((call) => call.arguments[0] === 60_000)) await setImmediate();
  t.mock.timers.tick(20_000);
  await failed;
});
const link = 'https://example.com/verify?a=1&b=2';

async function deliver(auth: unknown, settings: Record<string, string>, runAs: Job['runAs'] = 'system') {
  const sent: EmailMessage[] = [];
  const mailer = {
    description: 'test',
    async send(mail: EmailMessage) {
      sent.push(mail);
    },
  };
  const handler = sendEmailHandler(mailer, loadConfig({ ...TEST_SETTINGS, ...settings }).email.templates);
  await handler({ payload: { ...message, auth }, runAs } as Job);
  return sent[0];
}

test('an HTML-only override keeps the original text and subject and escapes dynamic values exactly once', async () => {
  const result = await deliver(
    { kind: 'passkey_added', link, passkeyName: '<Phone "A"> & {{to}}' },
    {
      'email.templates.passkey-added.html': '<a href="{{ link }}">{{passkeyName}}</a>',
    },
  );
  assert.deepEqual(result, {
    ...message,
    html: '<a href="https://example.com/verify?a=1&amp;b=2">&lt;Phone &quot;A&quot;&gt; &amp; {{to}}</a>',
  });
});

test('unconfigured kinds, emails without template data and request jobs keep their original content', async () => {
  const settings = { 'email.templates.verification.subject': 'Hello' };
  const auth = { kind: 'verification', link };
  assert.deepEqual(await deliver(auth, settings), { ...message, subject: 'Hello' });
  assert.deepEqual(await deliver({ kind: 'password_reset', link }, settings), message);
  assert.deepEqual(await deliver(undefined, settings), message);
  assert.deepEqual(await deliver(auth, settings, 'user'), message);
  assert.deepEqual(await deliver(auth, settings, 'anonymous'), message);
});

test('bad headers and unsupported or malformed placeholders fail at startup', () => {
  for (const [field, value] of [
    ['subject', 'Hello\nBcc: other'],
    ['subject', 'a'.repeat(999)],
    ['subject', '  '],
    ['text', 'Use {{code}}'],
    ['html', '<a href="{{ lnik }}">Verify</a>'],
    ['html', '{{link}'],
  ]) {
    const key = 'email.templates.verification.' + field;
    assert.throws(() => loadConfig({ ...TEST_SETTINGS, [key]: value }), new RegExp(key));
  }
});
