import assert from 'node:assert/strict';
import { once } from 'node:events';
import { type AddressInfo, createServer, Socket } from 'node:net';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { loadConfig } from '@unobase/core/internal';
import { TEST_SETTINGS } from '@unobase/testing/settings';

import { createMailer } from '../src/mailer.ts';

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
    }).send({ to: 'ana@example.com', subject: 'Confirm', text: 'Default text' }),
    /Greeting never received/,
  );
  const [socket] = (await once(silent, 'connection')) as [Socket];
  t.after(() => socket.destroy());
  // Connected: from then on, a minute without a word ends it too.
  while (!silence.mock.calls.some((call) => call.arguments[0] === 60_000)) await setImmediate();
  t.mock.timers.tick(20_000);
  await failed;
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
    const key = 'email.built-in.ub-verification.' + field;
    assert.throws(() => loadConfig({ ...TEST_SETTINGS, [key]: value }), new RegExp(key));
  }
});
