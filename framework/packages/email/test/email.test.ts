import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createMailer } from '../../email/src/mailer.ts';

test('the startup log says where emails go: the SMTP server and its security, or the log', () => {
  const smtp = { host: 'smtp.example.com', port: 587, username: '', password: '', security: 'starttls' as const };
  const description = (host: string) => createMailer({ from: 'no-reply@localhost', smtp: { ...smtp, host } }).description;
  assert.equal(description('smtp.example.com'), 'smtp (smtp.example.com:587, starttls)');
  assert.equal(description(''), 'log (no email.smtp.host)');
});
