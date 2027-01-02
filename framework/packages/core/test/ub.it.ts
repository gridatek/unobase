/**
 * `ub` in Node (docs/get-started/backend.md): who is calling, and the functions of SQL's `ub` by the same names. Needs
 * Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';
import { createAuthMiddleware } from 'better-auth/api';

import { auth } from '../../auth/src/index.ts';
import { jobs } from '../../jobs/src/index.ts';
import { rpc } from '../../rpc/src/index.ts';
import { createUnobase, type TransactionSql, type Unobase } from '../src/index.ts';

let db: Database;
let server: RunningServer;
let ub: Unobase;
/** Another backend in the same process. */
let other: Unobase;
let ada: { id: string; email: string; token: string };
let bob: typeof ada;
/** What the job handler `relay` saw. */
const relayed: unknown[] = [];

before(async () => {
  db = await startDatabase();
  other = await createUnobase({ settings: db.env() });
  server = await start({
    env: {
      ...db.env(),
      'jobs.concurrency': '1',
      'storage.public-url': 'https://cdn.example.com/photos/',
      'default-locale': 'en',
      translations: JSON.stringify({
        en: { home: { title: 'Welcome {{ name }}', empty: 'No posts' }, email: { custom: { ready: { subject: 'Ready' } } } },
        fr: { home: { title: 'Bienvenue {{name}}', empty: 'Aucun article' }, email: { custom: { ready: { subject: 'Prêt' } } } },
        'fr-CA': { home: { empty: 'Aucun billet' } },
      }),
    },
    features: [
      auth({
        plugins: [
          {
            id: 'told',
            hooks: {
              after: [
                {
                  matcher: (context) => context.path === '/update-user',
                  handler: createAuthMiddleware(async () => {
                    await ub.sendEmail(ub.getCurrentUserOrThrow().email, 'Changed', 'Your name has changed');
                  }),
                },
              ],
            },
          },
        ],
      }),
      rpc(),
      jobs({
        handlers: {
          relay: async (job, ub) => {
            const [row] = await ub.db.transaction((sql) => sql`SELECT ub.user_id() AS id, current_setting('role') AS role`);
            relayed.push({ user: job.userId, ...row, asked: message(() => ub.getCurrentUserOrThrow()) });
            await ub.enqueueJob('relayed', { from: job.id });
          },
        },
      }),
    ],
    publicRoutes: ['/api/open/:name'],
    configure: (app, backend) => {
      ub = backend;
      const functions = ub as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
      const call = async (name: string, args: unknown[]) => (await functions[name]!(...args)) ?? null;
      app.post('/api/open/:name', async (c) => c.json(await call(c.req.param('name'), await c.req.json())));
      app.post('/api/call/:name', async (c) => c.json(await call(c.req.param('name'), await c.req.json())));
      app.get('/api/other', (c) => {
        assert.ok(ub.requestId());
        assert.equal(other.requestId(), null);
        return c.json(message(() => other.getCurrentUser()));
      });
      app.get('/api/caller', async (c) => {
        await wait(Math.random() * 30);
        const [row] = await ub.db.transaction((sql) => sql`SELECT ub.user_id() AS id`);
        return c.json({
          id: ub.getCurrentUser()?.id ?? null,
          sql: row!.id,
          anonymous: ub.isAnonymous(),
          admin: ub.hasRole('admin'),
          twoFactor: ub.twoFactor(),
        });
      });
      app.post('/api/together', async (c) => {
        const { fail } = await c.req.json<{ fail: boolean }>();
        await ub.db.transaction(async (sql) => {
          await sql`UPDATE ub.kept SET n = n + 1`;
          await ub.enqueueJob('together');
          // One that is refused undoes only itself.
          await ub.enqueueJob('Not a kind').catch(() => {});
          await ub.publish('news', 'together');
          if (fail) throw new Error('undone');
        });
        return c.json(true);
      });
      app.post('/api/as-system', async (c) => {
        await ub.db.asSystem(() => ub.enqueueJob('by_system'));
        return c.json(true);
      });
    },
  });
  await db.owner`CREATE TABLE ub.kept AS SELECT 0 AS n`;
  await db.owner`GRANT SELECT, UPDATE ON ub.kept TO ub_caller`;
  [ada, bob] = [await signUp('ada'), await signUp('bob')];
});

after(async () => {
  await server?.close();
  await other?.close();
  await db?.stop();
});

beforeEach(async () => {
  await db.owner`DELETE FROM ub.jobs`;
  await db.owner`DELETE FROM ub.events`;
});

async function signUp(name: string): Promise<typeof ada> {
  const email = `${name}-${randomUUID()}@example.com`;
  const response = await fetch(`http://localhost:${server.port}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'correct-horse-battery', name }),
  });
  const { user } = (await response.json()) as { user: { id: string } };
  return { id: user.id, email, token: response.headers.get('set-auth-token')! };
}

/** `who`: null, a visitor. */
async function call(path: string, body?: unknown, who: typeof ada | null = ada): Promise<{ status: number; body: any }> {
  const response = await fetch(`http://localhost:${server.port}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: `Bearer ${who.token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

function message(work: () => unknown): string {
  try {
    work();
    return 'no error';
  } catch (error) {
    return (error as Error).message;
  }
}

/** The jobs and events there are, without what differs each time. */
async function sent() {
  const [row] = await db.owner`
    SELECT (SELECT coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'payload', payload, 'run_as', run_as, 'user_id', user_id,
              'later', run_at > now() + interval '1 minute', 'unique_key', unique_key, 'max_attempts', max_attempts, 'urgent', urgent) ORDER BY id), '[]') FROM ub.jobs) AS jobs,
           (SELECT coalesce(jsonb_agg(jsonb_build_object('channel', channel, 'event', event, 'payload', payload) ORDER BY id), '[]') FROM ub.events) AS events`;
  return row as unknown as { jobs: Record<string, unknown>[]; events: Record<string, unknown>[] };
}

test('storage helpers respect the caller, visibility and bucket', async () => {
  const file = randomUUID();
  const thumb = randomUUID();
  const receipt = randomUUID();
  await db.owner`INSERT INTO ub.files
    (id, owner_id, name, path, store, size, content_type, public, bucket, expires_at, thumbnail_path, thumbnail_size)
    VALUES (${file}, ${ada.id}, 'a.webp', ${file}, 'local/public', 80, 'image/webp', true, 'products',
            now() + interval '1 hour', ${thumb}, 20),
           (${receipt}, ${ada.id}, 'a.pdf', ${receipt}, 'local', 32, 'application/pdf', false, 'receipts',
            now() + interval '1 hour', NULL, NULL)`;
  assert.equal((await call('/api/call/claimUpload', [file, 'products'], bob)).body, false);
  assert.equal((await call('/api/call/claimUpload', [file, 'products', true])).body, true);
  assert.equal((await call('/api/call/publicPath', [file])).body, file);
  assert.equal((await call('/api/call/thumbnailPath', [file])).body, thumb);
  assert.equal((await call('/api/call/publicUrl', [file])).body, 'https://cdn.example.com/photos/' + file);
  assert.equal((await call('/api/call/thumbnailUrl', [file])).body, 'https://cdn.example.com/photos/' + thumb);
  assert.equal((await call('/api/open/publicUrl', [file], null)).body, 'https://cdn.example.com/photos/' + file);
  assert.equal(await other.db.asSystem(() => other.publicUrl(file)), 'http://localhost:10100/api/storage/public/' + file);
  assert.equal((await call('/api/call/publicUrl', [randomUUID()])).body, null);
  assert.equal((await call('/api/call/claimUpload', [receipt, 'receipts', true])).body, false);
  assert.equal((await call('/api/call/claimUpload', [receipt, 'receipts'])).body, true);
  assert.equal((await call('/api/call/publicPath', [receipt])).body, null);
  assert.equal((await call('/api/call/thumbnailPath', [receipt])).body, null);
  assert.equal((await call('/api/call/publicUrl', [receipt])).body, null);
  assert.equal((await call('/api/call/thumbnailUrl', [receipt])).body, null);
});

test('each function does what the one of SQL does, as the caller', async () => {
  const later = new Date(Date.now() + 3_600_000).toISOString();
  const twins: [name: string, args: unknown[], sql: (sql: TransactionSql) => Promise<{ value: unknown }[]>][] = [
    ['sendEmail', ['eve@example.com', 'Hi', 'Hello'], (sql) => sql`SELECT ub.send_email('eve@example.com', 'Hi', 'Hello') AS value`],
    ['sendEmail', ['eve@example.com', 'Hi', 'Hello', '<p>Hello</p>'], (sql) => sql`SELECT ub.send_email('eve@example.com', 'Hi', 'Hello', '<p>Hello</p>') AS value`],
    ['sendEmailToUser', [bob.id, 'Hi', 'Hello'], (sql) => sql`SELECT ub.send_email_to_user(${bob.id}, 'Hi', 'Hello') AS value`],
    ['enqueueJob', ['report'], (sql) => sql`SELECT ub.enqueue_job('report') AS value`],
    ['enqueueJob', ['report', { id: 1, tags: ['a'] }], (sql) => sql`SELECT ub.enqueue_job('report', '{"id": 1, "tags": ["a"]}') AS value`],
    [
      'enqueueJob',
      ['report', { id: 2 }, { runAt: later, uniqueKey: 'report:2', maxAttempts: 3, urgent: true }],
      (sql) => sql`SELECT ub.enqueue_job('report', '{"id": 2}', run_at => ${later}, unique_key => 'report:2', max_attempts => 3, urgent => true) AS value`,
    ],
    ['publish', ['news', 'told'], (sql) => sql`SELECT ub.publish('news', 'told') AS value`],
    ['publish', ['news', 'told', { id: 1 }], (sql) => sql`SELECT ub.publish('news', 'told', '{"id": 1}') AS value`],
    ['notifyUser', [bob.id, 'told', { id: 1 }], (sql) => sql`SELECT ub.notify_user(${bob.id}, 'told', '{"id": 1}') AS value`],
  ];
  for (const [name, args, twin] of twins) {
    const { status, body } = await call(`/api/call/${name}`, args);
    assert.equal(status, 200, `${name}: ${JSON.stringify(body)}`);
    const fromNode = await sent();
    assert.equal(fromNode.jobs.length + fromNode.events.length, 1, name);
    await db.owner`DELETE FROM ub.jobs`;
    await db.owner`DELETE FROM ub.events`;
    const [row] = await server.db.asUser(ada.id, twin);
    assert.deepEqual(fromNode, await sent(), name);
    // The job's id, as in SQL; nothing for an event.
    assert.equal(typeof body, typeof (row!.value || null), name);
    await db.owner`DELETE FROM ub.jobs`;
    await db.owner`DELETE FROM ub.events`;
  }
  // As a visitor too, on a public route.
  assert.equal((await call('/api/open/enqueueJob', ['report'], null)).status, 200);
  assert.deepEqual((await sent()).jobs.map(({ run_as, user_id }) => [run_as, user_id]), [['anonymous', null]]);
});

test("a wrong or missing argument: a 400 in PostgreSQL's words", async () => {
  for (const [name, args, expected] of [
    ['sendEmail', ['not an address', 'Hi', 'Hello'], /address/],
    ['sendEmail', [], /address/],
    ['sendEmail', ['eve@example.com', 'Hi'], /body/i],
    ['enqueueJob', ['Not a kind'], /kind/],
    ['enqueueJob', ['report', {}, { maxAttempts: 0 }], /attempts/],
    ['publish', ['news'], /event/i],
    ['notifyUser', ['not-an-id', 'told'], /uuid/],
  ] as const) {
    const { status, body } = await call(`/api/call/${name}`, args);
    assert.deepEqual([status, body.error], [400, 'invalid_input'], `${name} ${JSON.stringify(args)}: ${JSON.stringify(body)}`);
    assert.match(body.message, expected);
  }
  assert.deepEqual(await sent(), { jobs: [], events: [] });
});

test('in a transaction: sent with the change, or not at all', async () => {
  const kept = async () => (await db.owner`SELECT n FROM ub.kept`)[0]!.n;
  assert.equal((await call('/api/together', { fail: true })).status, 500);
  assert.deepEqual([await kept(), await sent()], [0, { jobs: [], events: [] }]);
  assert.equal((await call('/api/together', {})).status, 200);
  const { jobs, events } = await sent();
  assert.deepEqual([await kept(), jobs.map((job) => [job.kind, job.run_as]), events.length], [1, [['together', 'user']], 1]);
  // In one of the application's, they are the application's.
  assert.equal((await call('/api/as-system', {})).status, 200);
  assert.deepEqual((await sent()).jobs.map((job) => [job.kind, job.run_as, job.user_id]).at(-1), ['by_system', 'system', null]);
});

test('who is calling: each request has its own, many at once', async () => {
  const callers = Array.from({ length: 40 }, (_, i) => (i % 2 ? ada : bob));
  const answers = await Promise.all(callers.map((who) => call('/api/caller', undefined, who)));
  for (const [i, { id }] of callers.entries()) {
    assert.deepEqual(answers[i]!.body, { id, sql: id, anonymous: false, admin: false, twoFactor: false });
  }
});

test('who is calling, in the words of SQL; a name with OrThrow stops the request', async () => {
  await ub.grantRole(bob.id, 'moderator');
  const ask = (name: string, args: string[], who: typeof ada | null) => call(`/api/${who ? 'call' : 'open'}/${name}`, args, who);
  for (const [name, args, forBob, forVisitor] of [
    ['isAuthenticated', [], true, false],
    ['isAnonymous', [], false, true],
    ['hasRole', ['moderator'], true, false],
    ['hasRole', ['admin'], false, false],
    ['twoFactor', [], false, false],
  ] as [string, string[], boolean, boolean][]) {
    assert.deepEqual([(await ask(name, args, bob)).body, (await ask(name, args, null)).body], [forBob, forVisitor], `${name}(${args})`);
  }
  const { body } = await ask('getCurrentUser', [], bob);
  assert.deepEqual([body.id, body.email, body.roles.sort()], [bob.id, bob.email, ['moderator', 'user']]);
  assert.equal((await ask('getCurrentUserOrThrow', [], bob)).body.id, bob.id);
  assert.equal((await ask('getCurrentUser', [], null)).body, null);
  assert.deepEqual(await ask('hasRoleOrThrow', ['moderator'], bob), { status: 200, body: null });
  assert.deepEqual(await ask('hasRoleOrThrow', ['admin'], bob), { status: 403, body: { error: 'forbidden', message: 'This needs the admin role' } });
  for (const [name, args] of [['getCurrentUserOrThrow', []], ['hasRoleOrThrow', ['moderator']]] as const) {
    assert.equal((await ask(name, [...args], null)).status, 401, name);
  }
  await ub.revokeRole(bob.id, 'moderator');
  // Each backend knows its own requests only.
  assert.match((await call('/api/other')).body, /ub\.getCurrentUser\(\) outside a request/);
});

test("in Better Auth's hooks too: the user who calls /api/auth", async () => {
  assert.equal((await call('/api/auth/update-user', { name: 'Ada L.' })).status, 200);
  const { jobs } = await sent();
  assert.deepEqual(jobs.map((job) => [(job.payload as { to: string }).to, job.user_id]), [[ada.email, ada.id]]);
});

test("ub.userLocale(): any user's, as the app gave it", async () => {
  const locale = async () => (await call('/api/call/userLocale', [ada.id], bob)).body;
  assert.equal(await locale(), null);
  assert.equal((await call('/api/auth/update-user', { locale: 'fr-CA' })).status, 200);
  assert.equal(await locale(), 'fr-CA');
  assert.equal((await call('/api/auth/update-user', { locale: null })).status, 200);
  assert.equal(await locale(), null);
  assert.equal(await ub.db.asSystem(() => ub.userLocale(randomUUID())), null);
});

test('ub.texts(): the texts of a page in the closest locale, with the values given', async () => {
  const name = 'Ada';
  assert.deepEqual(await call('/api/open/texts', ['home', 'fr', { name }], null), {
    status: 200,
    body: { locale: 'fr', title: 'Bienvenue Ada', empty: 'Aucun article' },
  });
  // As an address may write it: only what differs is its own.
  assert.deepEqual(ub.texts('home', 'fr-ca', { name }), { locale: 'fr-CA', title: 'Bienvenue Ada', empty: 'Aucun billet' });
  for (const locale of ['de', 'not a locale', '', null, undefined]) {
    assert.deepEqual(ub.texts('home', locale, { name }), { locale: 'en', title: 'Welcome Ada', empty: 'No posts' }, String(locale));
  }
  // A value is never read as a template, and one that isn't given shows.
  assert.equal(ub.texts('home', 'en', { name: '{{ name }} $&' }).title, 'Welcome {{ name }} $&');
  assert.equal(ub.texts('home', 'en').title, 'Welcome {{ name }}');
  assert.match(message(() => ub.texts('hom', 'fr')), /ub\.texts\(\): no "hom" in emails\/translations\/ \(home, email\.custom\.ready\)/);
  // An email's, by where unobase.yaml has it: for a text that another renderer writes.
  assert.deepEqual(ub.texts('email.custom.ready', 'fr'), { locale: 'fr', subject: 'Prêt' });
  assert.match(message(() => other.texts('home', 'fr')), /ub\.texts\(\): .*translations\/ folder/);
});

test('in a job handler: as who the job runs as', async () => {
  for (const [expected, enqueue] of [
    [{ user: ada.id, id: ada.id, role: 'ub_caller' }, () => call('/api/call/enqueueJob', ['relay'])],
    [{ user: null, id: null, role: 'ub_caller' }, () => call('/api/open/enqueueJob', ['relay'], null)],
    [{ user: null, id: null, role: 'none' }, () => ub.db.asSystem(() => ub.enqueueJob('relay'))],
  ] as const) {
    relayed.length = 0;
    await enqueue();
    const relayedJobs = async () => (await sent()).jobs.filter((job) => job.kind === 'relayed');
    for (let i = 0; i < 100 && (await relayedJobs()).length === 0; i++) await wait(50);
    const [seen] = relayed as [{ asked: string }];
    const { asked, ...rest } = seen;
    assert.deepEqual(rest, expected);
    assert.match(asked, /ub\.getCurrentUserOrThrow\(\) .*job\.userId/);
    assert.deepEqual((await relayedJobs()).map((job) => job.user_id), [expected.user]);
    await db.owner`DELETE FROM ub.jobs`;
  }
});

test('outside a request and a job: nobody is calling, and it says so', async () => {
  for (const ask of [() => ub.getCurrentUser(), () => ub.getCurrentUserOrThrow(), () => ub.hasRoleOrThrow('admin'), () => ub.hasRole('admin'), () => ub.isAuthenticated(), () => ub.isAnonymous(), () => ub.twoFactor()]) {
    assert.match(message(ask), /^Unobase: ub\.\w+\(\) .*nobody is calling/);
  }
  await assert.rejects(ub.db.transaction(async () => 1), /ub\.db\.transaction\(\) .*nobody is calling.*ub\.db\.asSystem/);
  await assert.rejects(ub.sendEmail('eve@example.com', 'Hi', 'Hello'), /nobody is calling.*ub\.db\.asSystem/);
  assert.deepEqual(await sent(), { jobs: [], events: [] });
  await ub.db.asSystem(() => ub.sendEmail('eve@example.com', 'Hi', 'Hello'));
  assert.deepEqual((await sent()).jobs.map((job) => job.run_as), ['system']);
});

test("the application's own functions: schedules and roles, anywhere", async () => {
  const next = await ub.scheduleJob('nightly', '0 3 * * *', 'report', { id: 1 });
  assert.match(next, /^\d{4}-\d\d-\d\dT03:00:00\+00:00$/);
  const [schedule] = await db.owner`SELECT cron, kind, payload FROM ub.schedules WHERE name = 'nightly'`;
  assert.deepEqual({ ...schedule }, { cron: '0 3 * * *', kind: 'report', payload: { id: 1 } });
  assert.deepEqual([await ub.unscheduleJob('nightly'), await ub.unscheduleJob('nightly')], [true, false]);

  await ub.grantRole(bob.id, 'moderator');
  const role = async () => (await call('/api/auth/get-session', undefined, bob)).body.user.role;
  assert.match(await role(), /moderator/);
  // From a route too, whoever calls: the route checks them.
  assert.equal((await call('/api/call/revokeRole', [bob.id, 'moderator'])).status, 200);
  assert.doesNotMatch(await role(), /moderator/);
});

/** Never called: TypeScript checks it. */
export async function types(ub: Unobase): Promise<void> {
  (await ub.sendEmail('a@example.com', 'Hi', 'Hello', '<p>Hello</p>')).toFixed();
  // @ts-expect-error Null, for an address made up at signup.
  (await ub.sendEmailToUser('id', 'Hi', 'Hello')).toFixed();
  await ub.enqueueJob('report', { id: 1 }, { runAt: new Date(), uniqueKey: 'a', maxAttempts: 3 });
  // @ts-expect-error The body is missing.
  await ub.sendEmail('a@example.com', 'Hi');
  // @ts-expect-error Not an option.
  await ub.enqueueJob('report', {}, { attempts: 3 });
  // @ts-expect-error A payload is an object.
  await ub.publish('news', 'told', 'text');
  // @ts-expect-error A payload is an object.
  await ub.broadcast('news', 'told', 'text');
  await ub.recheckChannel('news', 'id');
  // Without the project's types: any function, as the rows of an untyped query.
  (await ub.db.fn.any({ id: 1 })).name.trim();
  // @ts-expect-error Maybe a visitor.
  void ub.getCurrentUser().id;
  void ub.getCurrentUserOrThrow().id;
}
