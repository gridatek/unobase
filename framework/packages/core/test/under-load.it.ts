/**
 * Many calls at once, slow ones, and a database without connections or that refuses them (docs/deploy/README.md, "Under
 * load"): who waits, what they are answered, and what the log says. Needs Docker.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { APP_USER, type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

let db: Database;
let server: RunningServer;
let token: string;
const user = { email: 'load@example.com', password: 'correct-horse-battery', name: 'Load' };

before(async () => {
  db = await startDatabase();
  await db.owner.unsafe(`
    CREATE FUNCTION fn.slow(seconds double precision) RETURNS text LANGUAGE sql VOLATILE AS $$ SELECT 'done' FROM pg_sleep(seconds) $$;
    COMMENT ON FUNCTION fn.slow(double precision) IS '@public';
    CREATE FUNCTION fn.broken() RETURNS integer LANGUAGE sql VOLATILE AS $$ SELECT 1 / 0 $$;
    COMMENT ON FUNCTION fn.broken() IS '@public';`);
  server = await start({
    env: { ...db.env(), 'db.pool-size': '2' },
    publicRoutes: ['/api/report', '/api/bug'],
    configure: (app, ub) => {
      app.get('/api/report', async (c) => {
        await ub.db.transaction((sql) => sql`SELECT pg_sleep(2.2)`);
        return c.json('done');
      });
      app.get('/api/bug', () => {
        throw new Error('no price', { cause: new Error('the catalogue is empty') });
      });
    },
  });
  token = (await call('/api/auth/sign-up/email', user)).headers.get('set-auth-token')!;
});

after(async () => {
  await server?.close();
  await db?.stop();
});

const call = (path: string, body?: object, { headers = {}, at = server }: { headers?: Record<string, string>; at?: RunningServer } = {}) =>
  fetch(`http://localhost:${at.port}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', Origin: at.config.appUrl, ...headers },
    ...(body && { body: JSON.stringify(body) }),
  });
const slow = (seconds: number, at = server) => call('/api/rpc/slow', { seconds }, { at });
const asUser = () => call('/api/rpc/hello', {}, { headers: { Authorization: `Bearer ${token}` } });
const answer = async (response: Promise<Response>) => [(await response).status, await (await response).json()];

/** Everything the backend writes while `work` runs. */
async function logged(work: () => Promise<unknown>): Promise<string[]> {
  const { log, warn, error } = console;
  const lines: string[] = [];
  const write = (...args: unknown[]) => void lines.push(...args.map(String).join(' ').split('\n'));
  Object.assign(console, { log: write, warn: write, error: write });
  try {
    await work();
  } finally {
    Object.assign(console, { log, warn, error });
  }
  return lines;
}
const matching = (lines: string[], pattern: RegExp) => lines.filter((line) => pattern.test(line)).length;

test('every connection held by slow calls: the others wait 10 seconds at most, the health check none', async () => {
  const lines = await logged(async () => {
    const held = [slow(11.5), slow(11.5)];
    await sleep(500);
    const began = performance.now();
    const waiting = [1, 2, 3].map(() => answer(call('/api/rpc/hello', {})));
    assert.deepEqual(await answer(call('/api/health')), [200, { status: 'UP' }]);
    assert.ok(performance.now() - began < 1500);
    for (const busy of await Promise.all(waiting)) {
      assert.deepEqual(busy, [503, { error: 'unavailable', message: 'Too many calls at once: try again in a moment' }]);
    }
    const waited = performance.now() - began;
    assert.ok(waited > 9000 && waited < 11_000, `${waited} ms`);
    for (const response of await Promise.all(held)) assert.equal(response.status, 200);
  });
  // Once each: who waited first (a call, the background jobs, or realtime), then who held the connections.
  assert.equal(matching(lines, /^Unobase: (POST \/api\/rpc\/hello|jobs|realtime) waited 10 s for a connection to the database/), 1, lines.join('\n'));
  assert.equal(matching(lines, /^Unobase: fn\.slow held a connection to the database for 11\.\d s/), 1, lines.join('\n'));
  assert.ok(lines.length <= 3, lines.join('\n'));
});

test("a slow transaction of the project's own route is named too", async () => {
  const lines = await logged(async () => assert.equal((await call('/api/report')).status, 200));
  assert.equal(matching(lines, /^Unobase: GET \/api\/report held a connection to the database for 2\.\d s/), 1, lines.join('\n'));
});

test('a failed call: the log names it, with the error and where it comes from, and no more', async () => {
  const broken = await logged(async () => assert.equal((await call('/api/rpc/broken', {})).status, 500));
  assert.match(broken[0]!, /^Unobase: POST \/api\/rpc\/broken failed \(request \w+\): PostgresError: division by zero \(22012\)$/);
  assert.ok(broken.some((line) => line.includes('SQL function "broken"')), broken.join('\n'));
  assert.ok(broken.length < 10 && !broken.some((line) => /severity|routine|node_modules/.test(line)), broken.join('\n'));

  const bug = await logged(async () => assert.equal((await call('/api/bug?key=secret')).status, 500));
  assert.match(bug[0]!, /^Unobase: GET \/api\/bug failed \(request \w+\): Error: no price$/);
  assert.ok(bug.some((line) => line.includes('under-load.it.ts')), bug.join('\n'));
  assert.equal(matching(bug, /Caused by: Error: the catalogue is empty/), 1);
});

test('people logging in, many at once: the others are answered as before', async () => {
  const login = () => call('/api/auth/sign-in/email', user);
  let began = performance.now();
  assert.equal((await login()).status, 200);
  const alone = performance.now() - began;

  let go = true;
  const logins = Array.from({ length: 20 }, async () => {
    while (go) assert.equal((await login()).status, 200);
  });
  const times: number[] = [];
  for (let i = 0; i < 15; i++) {
    began = performance.now();
    assert.equal((await asUser()).status, 200);
    times.push(performance.now() - began);
  }
  go = false;
  await Promise.all(logins);
  // Behind 20 passwords, a call took five times as long as a login.
  const median = times.sort((a, b) => a - b)[7]!;
  assert.ok(median < alone, `a call: ${median} ms, a login alone: ${alone} ms`);
});

test('no connection left for one more backend: it works with those it has, and says so', async () => {
  const [{ n }] = (await db.owner`SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = ${APP_USER}`) as unknown as [{ n: number }];
  await db.owner.unsafe(`ALTER ROLE ${APP_USER} CONNECTION LIMIT ${n + 4}`);
  let second: RunningServer | undefined;
  try {
    const lines = await logged(async () => {
      second = await start({ env: { ...db.env(), 'db.pool-size': '8' } });
      for (const response of await Promise.all(Array.from({ length: 12 }, () => slow(0.2, second)))) assert.equal(response.status, 200);
    });
    assert.equal(matching(lines, /^Unobase: PostgreSQL at .* has no connection left for this backend.*too many connections/), 1, lines.join('\n'));
  } finally {
    await second?.close();
    await db.owner.unsafe(`ALTER ROLE ${APP_USER} CONNECTION LIMIT -1`);
  }
});

test('a database that refuses everyone: 503, a short log, and back by itself', async () => {
  const lines = await logged(async () => {
    await db.owner.unsafe(`ALTER ROLE ${APP_USER} NOLOGIN`);
    await db.owner`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = ${APP_USER}`;
    await sleep(3000);
    const refused = [503, { error: 'unavailable', message: "The database doesn't answer: try again in a moment" }];
    for (let i = 0; i < 3; i++) {
      assert.deepEqual(await answer(call('/api/rpc/hello', {})), refused);
      assert.deepEqual(await answer(asUser()), refused);
      assert.deepEqual(await answer(call('/api/auth/sign-in/email', user)), refused);
    }
    assert.equal((await call('/api/health')).status, 503);
  });
  assert.equal(matching(lines, /^Unobase: PostgreSQL at .* refused the connection: role .* is not permitted to log in/), 1, lines.join('\n'));
  assert.ok(lines.length <= 3, `${lines.length} lines:\n${lines.slice(0, 30).join('\n')}`);

  await db.owner.unsafe(`ALTER ROLE ${APP_USER} LOGIN`);
  const began = performance.now();
  while ((await asUser()).status !== 200) {
    assert.ok(performance.now() - began < 5000);
    await sleep(100);
  }
});
