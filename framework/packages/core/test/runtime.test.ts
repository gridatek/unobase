import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';

import { TEST_SETTINGS as settings } from '@unobase/testing/settings';
import { createUnobase } from '../src/index.ts';
import { createRuntime } from '../src/backend.ts';
import { requestContext } from '../src/request.ts';

test('a worker can run without HTTP, with a single shutdown in reverse setup order', async () => {
  const calls: string[] = [];
  const ub = await createUnobase({
    settings,
    features: ['first', 'second'].map((name) => ({
      name,
      start() {
        calls.push(name + ' start');
      },
      ready() {
        calls.push(name + ' ready');
      },
      stop() {
        calls.push(name + ' stop');
      },
    })),
  });
  await ub.start();
  await assert.rejects(ub.start(), /already started/);
  await Promise.all([ub.close(), ub.close()]);
  assert.deepEqual(calls, ['first start', 'second start', 'first ready', 'second ready', 'second stop', 'first stop']);
  await assert.rejects(ub.start(), /closed/);
});

test('native startup validates routes, needs a server for HTTP features and unwinds on failure', async () => {
  let stopped = 0;
  const feature = {
    name: 'sockets',
    listening() {
      throw new Error('attach failed');
    },
    stop() {
      stopped++;
    },
  };
  const options = { settings, publicRoutes: ['/public'], features: [feature] };
  const make = () => createRuntime(options, () => [{ method: 'GET', path: '/public' }]);
  await assert.rejects((await createUnobase(options)).start(), /no route/);
  await assert.rejects((await make()).start(), /sockets needs an HTTP server/);
  await assert.rejects((await make()).start(createServer()), /attach failed/);
  assert.equal(stopped, 3);
});

test('shutdown continues when a stop hook fails', async () => {
  let stopped = false;
  const ub = await createUnobase({
    settings,
    features: [
      {
        name: 'first',
        stop() {
          stopped = true;
        },
      },
      {
        name: 'second',
        stop() {
          throw new Error('failed');
        },
      },
    ],
  });
  await assert.rejects(ub.close(), AggregateError);
  assert.equal(stopped, true);
});

test('stop() ends streams and workers and leaves the database, which close() closes', async () => {
  const calls: string[] = [];
  const feature = (name: string, stop: () => void) => ({ name, stop });
  for (const broken of [false, true]) {
    calls.length = 0;
    const ub = await createUnobase({
      settings,
      features: [
        feature('stream', () => {
          calls.push('stream');
          if (broken) throw new Error('failed');
        }),
      ],
    });
    const closeDb = ub.db.close;
    ub.db.close = async () => {
      calls.push('database');
      await closeDb();
    };
    await ub.start();
    if (broken) await assert.rejects(ub.stop(), AggregateError);
    else await Promise.all([ub.stop(), ub.stop()]);
    assert.deepEqual(calls, ['stream']);
    assert.equal((await ub.handle(new Request('http://localhost/'))).response?.status, 503);
    if (broken) await assert.rejects(ub.close(), AggregateError);
    else await Promise.all([ub.close(), ub.close()]);
    assert.deepEqual(calls, ['stream', 'database']);
  }
});

test('the request database requires a user even on public routes', async () => {
  const ub = await createUnobase({ settings });
  try {
    const caller = requestContext(ub.db, { user: null, tokenRoles: null, twoFactorPassed: false, twoFactorMissing: false });
    await assert.rejects(
      caller.db.transaction(async () => 'never'),
      { status: 401 },
    );
    assert.equal('asSystem' in caller.db, false);
  } finally {
    await ub.close();
  }
});

test('who is calling, in the words of SQL: isAuthenticated, isAnonymous, hasRole; requireRole refuses with the same answer', async () => {
  const ub = await createUnobase({ settings });
  try {
    const user = { id: '7b0c1a52-3f1e-4c55-9a59-2f7f4b0f6a01', email: 'ada@example.com', emailVerified: true, name: 'Ada', image: null, roles: ['moderator'], twoFactor: false };
    const ada = requestContext(ub.db, { user, tokenRoles: null, twoFactorPassed: false, twoFactorMissing: false });
    assert.deepEqual([ada.isAuthenticated(), ada.isAnonymous(), ada.hasRole('moderator'), ada.hasRole('admin')], [true, false, true, false]);
    // TypeScript knows it too: no `!` or `?.` on the user after isAuthenticated(), and still so after asking for roles.
    assert.equal(ada.isAuthenticated() && ada.user.id, user.id);
    assert.equal(ada.isAuthenticated() && !(ada.hasRole('admin') || ada.hasRole('agent')) && ada.user.id, user.id);
    assert.equal(ada.requireRole('moderator').id, user.id);
    assert.throws(() => ada.requireRole('admin'), { status: 403, message: 'This needs the admin role' });

    const visitor = requestContext(ub.db, { user: null, tokenRoles: null, twoFactorPassed: false, twoFactorMissing: false });
    assert.deepEqual([visitor.isAuthenticated(), visitor.isAnonymous(), visitor.hasRole('moderator')], [false, true, false]);
    assert.throws(() => visitor.requireRole('moderator'), { status: 401 });
  } finally {
    await ub.close();
  }
});

test('close during startup waits for hooks and requests stay unavailable', async () => {
  const calls: string[] = [];
  const ub = await createUnobase({
    settings,
    features: [
      {
        name: 'slow',
        async start() {
          await new Promise((resolve) => setImmediate(resolve));
          calls.push('started');
        },
        stop() {
          calls.push('stopped');
        },
      },
    ],
  });
  const start = ub.start();
  const close = ub.close();
  await assert.rejects(start, /closed during startup/);
  await close;
  assert.deepEqual(calls, ['started', 'stopped']);
  assert.equal((await ub.handle(new Request('http://localhost/'))).response?.status, 503);
});
