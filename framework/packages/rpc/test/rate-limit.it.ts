/**
 * How many calls a user or a visitor may make (docs/get-started/backend.md, "How many calls"): `@rate-limit` in a SQL
 * function's comment, `ub.rateLimitOrThrow()` in a route. Two real servers on one PostgreSQL migrated by Flyway. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';

import { auth } from '@unobase/auth';
import { exposedFunctions, rpc } from '@unobase/rpc';
import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

let db: Database;
let server: RunningServer;
let second: RunningServer;

before(async () => {
  db = await startDatabase();
  await db.owner.unsafe(`
    CREATE FUNCTION fn.contact(message text DEFAULT '') RETURNS text LANGUAGE plpgsql AS $$
      BEGIN IF message = 'bad' THEN RAISE EXCEPTION 'No'; END IF; RETURN 'thanks'; END $$;
    COMMENT ON FUNCTION fn.contact(text) IS E'Writes to us.\\n@public\\n@rate-limit 3/minute';
    CREATE FUNCTION fn.free() RETURNS integer STABLE LANGUAGE sql AS $$ SELECT 1 $$;
    COMMENT ON FUNCTION fn.free() IS '@public';
    CREATE FUNCTION fn.daily() RETURNS integer STABLE LANGUAGE sql AS $$ SELECT 1 $$;
    COMMENT ON FUNCTION fn.daily() IS E'@method get\\n@rate-limit 1/day';`);
  const env = { ...db.env(), 'backend.client-address-header': 'x-real-ip' };
  const options = {
    env,
    features: [auth(), rpc()],
    publicRoutes: ['/api/search'],
  };
  [server, second] = await Promise.all(
    [1, 2].map(() =>
      start({
        ...options,
        configure: (app, ub) => {
          app.get('/api/search', async (c) => {
            await ub.rateLimitOrThrow('search', 2, 'hour');
            return c.json({ found: 0 });
          });
        },
      }),
    ),
  ) as [RunningServer, RunningServer];
});

after(async () => {
  await server?.close();
  await second?.close();
  await db?.stop();
});

beforeEach(async () => {
  await db.owner`DELETE FROM ub.call_counts`;
});

interface Caller {
  /** The browser's address, as the proxy gives it. */
  from?: string;
  token?: string;
}

async function ask(path: string, { from = '203.0.113.1', token }: Caller = {}, body?: object, at = server) {
  const response = await fetch(`http://localhost:${at.port}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Real-IP': from, ...(token && { Authorization: `Bearer ${token}` }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as { error?: string; message?: string; retryAfter?: number } };
}

const contact = async (caller?: Caller, message = 'hello', at?: RunningServer) => (await ask('/api/rpc/contact', caller, { message }, at)).status;

async function signUp(): Promise<string> {
  const response = await fetch(`http://localhost:${server.port}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${randomUUID()}@example.com`, password: 'correct-horse-battery', name: 'Ada' }),
  });
  return response.headers.get('set-auth-token')!;
}

test('@rate-limit: so many calls for each visitor, then a 429 that says when to come back', async () => {
  // One that fails counts too: its own transaction is undone, not the count.
  assert.deepEqual([await contact(), await contact({}, 'bad'), await contact()], [200, 400, 200]);
  const { status, body } = await ask('/api/rpc/contact', {}, { message: 'again' });
  assert.equal(status, 429);
  const { retryAfter } = body;
  assert.ok(retryAfter! > 50 && retryAfter! <= 60, String(retryAfter));
  assert.deepEqual(body, { error: 'too_many_requests', message: `Too many calls: try again in ${retryAfter} seconds`, retryAfter });

  // Another function, another visitor. An IPv6 connection has many addresses: one count.
  assert.equal((await ask('/api/rpc/free', {}, {})).status, 200);
  assert.equal(await contact({ from: '203.0.113.2' }), 200);
  for (const end of ['1', '2', 'ffff:1:2:3']) assert.equal(await contact({ from: `2001:db8:0:7:${end.includes(':') ? '' : ':'}${end}` }), 200);
  assert.equal(await contact({ from: '2001:db8:0:7::9' }), 429);
  assert.equal(await contact({ from: '2001:db8:0:8::9' }), 200);

  // The minute has passed.
  await db.owner`UPDATE ub.call_counts SET resets_at = now()`;
  assert.deepEqual([await contact(), await contact(), await contact(), await contact()], [200, 200, 200, 429]);
});

test('a logged-in user is counted wherever they are, apart from the others at the same address', async () => {
  const [ada, bob] = [await signUp(), await signUp()];
  for (const from of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) assert.equal(await contact({ from, token: ada }), 200);
  assert.equal(await contact({ from: '203.0.113.4', token: ada }), 429);
  assert.deepEqual([await contact({ token: bob }), await contact()], [200, 200]);
  // GET too; a call that needs a login isn't counted without one.
  assert.equal((await ask('/api/rpc/daily')).status, 401);
  assert.equal((await ask('/api/rpc/daily', { token: ada })).status, 200);
  const { status, body } = await ask('/api/rpc/daily', { token: ada });
  assert.deepEqual([status, body.message], [429, 'Too many calls: try again in 24 hours']);
});

test('many at once, on two instances: never one more than the limit', async () => {
  const answers = await Promise.all(Array.from({ length: 40 }, (_, i) => contact({}, 'hello', i % 2 ? server : second)));
  assert.deepEqual([200, 429].map((status) => answers.filter((answer) => answer === status).length), [3, 37]);
});

test('the counts that are over are deleted', async () => {
  await db.owner`INSERT INTO ub.call_counts SELECT 'old ' || n, 1, now() - interval '1 hour' FROM generate_series(1, 50) n`;
  const fresh = await start({ env: db.env(), features: [auth(), rpc()] });
  try {
    assert.equal(await contact({}, 'hello', fresh), 200);
  } finally {
    await fresh.close();
  }
  assert.deepEqual((await db.owner`SELECT count(*)::int AS left FROM ub.call_counts`)[0], { left: 1 });
});

test('ub.rateLimitOrThrow(): the same in a route; what is wrong in the code is said', async () => {
  assert.deepEqual([(await ask('/api/search')).status, (await ask('/api/search')).status], [200, 200]);
  const { status, body } = await ask('/api/search');
  assert.deepEqual([status, body.error, body.message], [429, 'too_many_requests', 'Too many calls: try again in 60 minutes']);
  assert.equal((await ask('/api/search', { from: '203.0.113.2' })).status, 200);

  await assert.rejects(server.rateLimitOrThrow('search', 2, 'hour'), /ub\.rateLimitOrThrow\(\) outside a request/);
  for (const [max, per] of [[0, 'hour'], [1.5, 'hour'], [2, 'week']] as [number, 'hour'][]) {
    await assert.rejects(server.rateLimitOrThrow('search', max, per), /a whole number of calls .* second, minute, hour or day/);
  }
});

test('a @rate-limit that is not written right: the function is not exposed, rather than without a limit', async () => {
  const wrong = ['@rate-limit 5 per minute', '@rate-limit', '@rate-limit 0/minute', '@rate-limit 5/week', ' @rate-limit 5/minute', '@ratelimit 5/minute', '@rate-limit 5/minute\n@rate-limit 9/day'];
  await db.owner.unsafe(wrong.map((comment, i) => `CREATE FUNCTION fn.wrong_${i}() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$;
    COMMENT ON FUNCTION fn.wrong_${i}() IS '@public\n${comment}';`).join('\n'));
  try {
    const { functions, refused } = await exposedFunctions(db.owner);
    assert.deepEqual(functions.get('contact')?.rateLimit, { max: 3, per: 'minute' });
    assert.equal(functions.get('free')?.rateLimit, undefined);
    for (const i of wrong.keys()) {
      assert.match(refused.get(`wrong_${i}`) ?? 'exposed', /^its limit isn't one: write @rate-limit 5\/minute \(second, minute, hour or day\), once, alone on its line$/, wrong[i]);
    }
  } finally {
    for (const i of wrong.keys()) await db.owner.unsafe(`DROP FUNCTION fn.wrong_${i}()`);
  }
});
