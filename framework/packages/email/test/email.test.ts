import assert from 'node:assert/strict';
import { test } from 'node:test';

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
