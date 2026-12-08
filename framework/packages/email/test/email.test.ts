import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createMailer, emailMessage } from '../../email/src/mailer.ts';

const NO_SMTP = {
  from: 'Unobase <no-reply@localhost>',
  smtp: { host: '', port: 587, username: '', password: '', security: 'starttls' as const },
};

test('without an SMTP server, emails are written to the log', async () => {
  const lines: string[] = [];
  const mailer = createMailer(NO_SMTP, (line) => lines.push(line));
  assert.equal(mailer.description, 'log (no email.smtp.host)');
  await mailer.send({ to: 'me@example.com', subject: 'Hello', text: 'Hi there' });
  assert.deepEqual(lines, ['Unobase: email to me@example.com: Hello\nHi there']);
});

test('with an SMTP server: its address and security in the description', () => {
  const mailer = createMailer({ ...NO_SMTP, smtp: { ...NO_SMTP.smtp, host: 'smtp.example.com' } });
  assert.equal(mailer.description, 'smtp (smtp.example.com:587, starttls)');
});

test('a send_email payload needs to, subject and text strings; html is optional', () => {
  assert.deepEqual(emailMessage({ to: 'a@b.c', subject: 's', text: 't' }), { to: 'a@b.c', subject: 's', text: 't' });
  assert.deepEqual(emailMessage({ to: 'a@b.c', subject: 's', text: 't', html: '<p>t</p>' }).html, '<p>t</p>');
  assert.throws(() => emailMessage({ to: 'a@b.c', subject: 's' }), /needs "to", "subject" and "text"/);
  assert.throws(() => emailMessage(null), /needs "to", "subject" and "text"/);
  assert.throws(() => emailMessage({ to: 'a@b.c', subject: 's', text: 't', html: 1 }), /"html" must be a string/);
});

test("a failed job's error is never empty: a connection refused on every address is an AggregateError", async () => {
  const { errorText } = await import('../../jobs/src/worker.ts');
  const refused = (address: string) =>
    Object.assign(new Error(`connect ECONNREFUSED ${address}:1`), { code: 'ECONNREFUSED' });
  assert.equal(
    errorText(new AggregateError([refused('::1'), refused('127.0.0.1')])),
    'connect ECONNREFUSED ::1:1; connect ECONNREFUSED 127.0.0.1:1',
  );
  assert.equal(errorText(Object.assign(new Error(''), { code: 'ESOCKET' })), 'ESOCKET');
  assert.equal(errorText(new TypeError('')), 'TypeError');
  assert.equal(errorText('plain'), 'plain');
});
