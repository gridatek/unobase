import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Job } from '@unobase/jobs';

import { type AuthEmailTemplates, createMailer, email, type EmailMessage, sendEmailHandler } from '../src/index.ts';

test('the startup log says where emails go: the SMTP server and its security, or the log', () => {
  const smtp = { host: 'smtp.example.com', port: 587, username: '', password: '', security: 'starttls' as const };
  const description = (host: string) =>
    createMailer({ from: 'no-reply@localhost', smtp: { ...smtp, host } }).description;
  assert.equal(description('smtp.example.com'), 'smtp (smtp.example.com:587, starttls)');
  assert.equal(description(''), 'log (no email.smtp.host)');
});

const message = { to: 'ana@example.com', subject: 'Confirm', text: 'Default text' };
const verification = { ...message, auth: { kind: 'verification', link: 'https://example.com/verify' } };

async function deliver(payload: unknown, templates: AuthEmailTemplates, runAs: Job['runAs'] = 'system') {
  const sent: EmailMessage[] = [];
  const handler = sendEmailHandler(
    {
      description: 'test',
      async send(mail) {
        sent.push(mail);
      },
    },
    templates,
  );
  await handler({ payload, runAs } as Job);
  return sent;
}

test('templates leave the recipient fixed and only supply message content', async () => {
  const result = await deliver(verification, {
    verification: ({ link }) => ({ to: 'wrong@example.com', subject: 'Welcome', text: link }),
  });
  assert.deepEqual(result, [{ ...message, subject: 'Welcome', text: verification.auth.link }]);
});

test('unconfigured kinds, older jobs and request jobs keep their original content', async () => {
  const templates = {
    verification: () => {
      throw new Error('unexpected render');
    },
  };
  assert.deepEqual(await deliver(verification, {}), [message]);
  assert.deepEqual(await deliver(message, templates), [message]);
  assert.deepEqual(await deliver(verification, templates, 'user'), [message]);
  assert.deepEqual(await deliver(verification, templates, 'anon'), [message]);
});

test('an invalid template or renderer error fails the job without putting secrets in its error', async () => {
  for (const result of [
    { subject: 'Header\nBcc: other', text: 'Hello' },
    { subject: ' ', text: 'Hello' },
    { subject: 'a'.repeat(999), text: 'Hello' },
    { subject: 'Welcome', text: '' },
    { subject: 'Welcome', text: 'Hello', html: 42 },
  ]) {
    await assert.rejects(deliver(verification, { verification: () => result } as AuthEmailTemplates), /verification/);
  }
  await assert.rejects(
    deliver(verification, {
      verification: async ({ link }) => {
        throw new Error(link);
      },
    }),
    { message: 'Failed to render the verification email template' },
  );
});

test('misspelled and non-function templates fail at startup', () => {
  // @ts-expect-error Node can run a backend without type checking.
  assert.throws(() => email({ templates: { verifycation: () => message } }), /unknown option "verifycation"/);
  // @ts-expect-error Templates must be keyed by message type.
  assert.throws(() => email({ templates: () => message }), /email.templates/);
  // @ts-expect-error A template must be a function.
  assert.throws(() => email({ templates: { verification: 'Hi' } }), /verification/);
});
