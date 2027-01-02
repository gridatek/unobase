/**
 * A call sent again with its `Idempotency-Key` does its work once (docs/get-started/backend.md, "A call sent twice"): a
 * SQL function at /api/rpc, `ub.db.once()` in a route. Two real servers on one PostgreSQL migrated by Flyway. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';

import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

let db: Database;
let server: RunningServer;
let second: RunningServer;
let ada: string;
let bob: string;

before(async () => {
  db = await startDatabase();
  await db.owner.unsafe(`
    CREATE TABLE public.orders (id integer GENERATED ALWAYS AS IDENTITY, user_id uuid, product text NOT NULL);
    CREATE TABLE public.stock (product text PRIMARY KEY);
    GRANT SELECT, INSERT ON public.orders, public.stock TO ub_caller;
    CREATE FUNCTION fn.place_order(product text, seconds numeric DEFAULT 0) RETURNS jsonb LANGUAGE plpgsql AS $$
      DECLARE placed public.orders;
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM public.stock s WHERE s.product = place_order.product) THEN RAISE EXCEPTION 'Out of stock'; END IF;
        INSERT INTO public.orders (user_id, product) VALUES (ub.user_id(), product) RETURNING * INTO placed;
        PERFORM pg_sleep(seconds);
        RETURN jsonb_build_object('id', placed.id, 'big', 9007199254740993);
      END $$;
    CREATE FUNCTION fn.order_quietly(product text) RETURNS void LANGUAGE sql AS $$
      INSERT INTO public.orders (user_id, product) VALUES (ub.user_id(), product) $$;
    COMMENT ON FUNCTION fn.order_quietly(text) IS E'@public\\n@method put, delete';
    CREATE FUNCTION fn.count_orders() RETURNS bigint STABLE LANGUAGE sql AS $$ SELECT count(*) FROM public.orders $$;
    COMMENT ON FUNCTION fn.count_orders() IS '@method get, query';`);
  const options = {
    env: db.env(),
    features: [auth(), rpc()],
    publicRoutes: ['/api/guest-orders'],
  };
  [server, second] = await Promise.all(
    [1, 2].map(() =>
      start({
        ...options,
        configure: (app, ub) => {
          const order = async (c: { req: { json(): Promise<any> }; json(body: object): Response }) => {
            const { product } = await c.req.json();
            const placed = await ub.db.once({ product }, async (sql) => {
              const [row] = await sql<{ id: number }[]>`
                INSERT INTO public.orders (user_id, product) VALUES (ub.user_id(), ${product}) RETURNING id`;
              if (product === 'broken') throw new Error('After the insert');
              return { id: row!.id, at: new Date(0) };
            });
            return c.json(placed);
          };
          app.post('/api/orders', order);
          app.post('/api/other-orders', order);
          app.post('/api/guest-orders', order);
          app.post('/api/quiet-orders', async (c) => {
            const nothing = await ub.db.once({}, async (sql) => void (await sql`INSERT INTO public.orders (product) VALUES ('quiet')`));
            return c.json({ nothing: nothing === undefined });
          });
        },
      }),
    ),
  ) as [RunningServer, RunningServer];
  [ada, bob] = (await Promise.all([signUp(), signUp()])) as [string, string];
});

after(async () => {
  await server?.close();
  await second?.close();
  await db?.stop();
});

beforeEach(async () => {
  await db.owner.unsafe("TRUNCATE public.orders, public.stock, ub.call_answers; INSERT INTO public.stock VALUES ('book'), ('pen')");
});

async function signUp(): Promise<string> {
  const response = await fetch(`http://localhost:${server.port}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${randomUUID()}@example.com`, password: 'correct-horse-battery', name: 'Ada' }),
  });
  return response.headers.get('set-auth-token')!;
}

interface Call {
  key?: string;
  /** The session's token; null: a visitor. */
  token?: string | null;
  at?: RunningServer;
  method?: string;
  signal?: AbortSignal;
}

/** The answer's status and its text, as it was sent. */
async function call(path: string, body: object | undefined, { key, token = ada, at = server, method = 'POST', signal }: Call = {}) {
  const response = await fetch(`http://localhost:${at.port}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(key !== undefined && { 'Idempotency-Key': key }),
    },
    ...(body && { body: JSON.stringify(body) }),
    ...(signal && { signal }),
  });
  return { status: response.status, text: await response.text() };
}

const order = (product: string, options?: Call, seconds?: number) => call('/api/rpc/place_order', { product, seconds }, options);
const code = ({ status, text }: { status: number; text: string }) => `${status} ${JSON.parse(text).error}`;
const orders = async () => (await db.owner<{ product: string }[]>`SELECT product FROM public.orders ORDER BY id`).map((row) => row.product);

test('sent again with its key: the first answer, and one order, whichever instance answers', async () => {
  const key = randomUUID();
  const first = await order('book', { key });
  assert.equal(first.status, 200);
  // Exact, as the first one: not read as JavaScript's numbers in between.
  assert.match(first.text, /"big": ?9007199254740993/);
  assert.deepEqual(await order('book', { key }), first);
  assert.deepEqual(await order('book', { key, at: second }), first);
  assert.deepEqual(await orders(), ['book']);

  // Another key is another order; without one, each call is.
  assert.notEqual((await order('book', { key: randomUUID() })).text, first.text);
  await order('book');
  await order('book');
  assert.deepEqual(await orders(), ['book', 'book', 'book', 'book']);
});

test('a function that returns nothing, and its other methods', async () => {
  for (const method of ['PUT', 'DELETE']) {
    const key = randomUUID();
    for (let i = 0; i < 2; i++) assert.deepEqual(await call('/api/rpc/order_quietly', { product: method }, { key, method }), { status: 204, text: '' });
  }
  assert.deepEqual(await orders(), ['PUT', 'DELETE']);
});

test('two at the same moment: the second waits for the first, and has its answer', async () => {
  const key = randomUUID();
  const answers = await Promise.all([order('book', { key }, 0.5), order('book', { key, at: second }, 0.5), order('book', { key }, 0.5)]);
  assert.deepEqual(new Set(answers.map(({ status, text }) => `${status} ${text}`)).size, 1);
  assert.equal(answers[0].status, 200);
  assert.deepEqual(await orders(), ['book']);
});

test('a call that failed, or whose caller left, kept nothing: the next one runs', async () => {
  const key = randomUUID();
  assert.equal(code(await order('lamp', { key })), '400 function_error');
  await db.owner`INSERT INTO public.stock VALUES ('lamp')`;
  assert.equal((await order('lamp', { key })).status, 200);

  // A phone that loses its network while the function runs.
  const cut = randomUUID();
  await assert.rejects(order('pen', { key: cut, signal: AbortSignal.timeout(300) }, 1.5));
  assert.equal((await order('pen', { key: cut }, 1.5)).status, 200);
  assert.deepEqual(await orders(), ['lamp', 'pen']);
});

test('the same key for another call is refused, never answered with the first', async () => {
  const key = randomUUID();
  await order('book', { key });
  assert.equal(code(await order('pen', { key })), '422 key_reused');
  assert.equal(code(await call('/api/rpc/order_quietly', { product: 'book' }, { key, method: 'PUT' })), '422 key_reused');
  assert.equal(code(await call('/api/orders', { product: 'book' }, { key })), '422 key_reused');
  assert.deepEqual(await orders(), ['book']);
});

test("a key is its user's: someone else's is another one, and a visitor has none", async () => {
  const key = 'order-1';
  const first = await order('book', { key });
  const his = await order('book', { key, token: bob });
  assert.equal(his.status, 200);
  assert.notEqual(his.text, first.text);
  assert.equal(code(await call('/api/rpc/order_quietly', { product: 'book' }, { key, token: null, method: 'PUT' })), '400 key_needs_login');
  assert.equal((await call('/api/rpc/order_quietly', { product: 'gift' }, { token: null, method: 'PUT' })).status, 204);
  assert.deepEqual(await orders(), ['book', 'book', 'gift']);
});

test('what a session with a second step was answered, one without it is not', async () => {
  const key = randomUUID();
  await db.owner`UPDATE ub.sessions SET two_factor = true WHERE token = ${ada.split('.')[0]!}`;
  try {
    assert.equal((await order('book', { key })).status, 200);
  } finally {
    await db.owner`UPDATE ub.sessions SET two_factor = NULL`;
  }
  assert.equal(code(await order('book', { key })), '422 key_reused');
});

test('GET and QUERY only read: a key changes nothing for them', async () => {
  const key = randomUUID();
  assert.equal((await call('/api/rpc/count_orders', undefined, { key, method: 'GET' })).text, '0');
  await order('book');
  assert.equal((await call('/api/rpc/count_orders', undefined, { key, method: 'GET' })).text, '1');
  assert.equal((await call('/api/rpc/count_orders', {}, { key, method: 'QUERY' })).text, '1');
});

test('an empty key and one over 255 characters are refused', async () => {
  for (const key of ['', 'k'.repeat(256)]) assert.equal(code(await order('book', { key })), '400 invalid_key', key);
  assert.equal((await order('book', { key: 'k'.repeat(255) })).status, 200);
  assert.deepEqual(await orders(), ['book']);
});

test('an expired key can be reused even when the cleanup batch is full', async () => {
  const key = randomUUID();
  await order('book', { key });
  await db.owner`UPDATE ub.call_answers SET created_at = now() - interval '25 hours'`;
  await db.owner`
    INSERT INTO ub.call_answers (user_id, key, call, created_at)
    SELECT user_id, 'older-' || n, call, now() - interval '26 hours'
    FROM ub.call_answers CROSS JOIN generate_series(1, 101) n`;
  assert.equal((await order('pen', { key })).status, 200);
  assert.deepEqual(await orders(), ['book', 'pen']);
});

test('kept a day, then deleted by the calls that follow; with its user too', async () => {
  const key = randomUUID();
  await order('book', { key });
  await db.owner`UPDATE ub.call_answers SET created_at = now() - interval '23 hours'`;
  await order('book', { key: randomUUID() });
  assert.equal((await order('book', { key })).status, 200);
  assert.deepEqual(await orders(), ['book', 'book']);

  await db.owner`UPDATE ub.call_answers SET created_at = now() - interval '25 hours'`;
  await order('book', { key: 'the only one left' });
  assert.deepEqual([...(await db.owner`SELECT key FROM ub.call_answers`)], [{ key: 'the only one left' }]);

  const leaving = await signUp();
  await order('book', { key, token: leaving });
  await db.owner`DELETE FROM ub.users WHERE id = (SELECT user_id FROM ub.sessions WHERE token = ${leaving.split('.')[0]!})`;
  assert.deepEqual([...(await db.owner`SELECT key FROM ub.call_answers`)], [{ key: 'the only one left' }]);
});

test('ub.db.once: the same in a route', async () => {
  const key = randomUUID();
  const first = await call('/api/orders', { product: 'book' }, { key });
  assert.equal(first.status, 200);
  assert.match(first.text, /1970-01-01T00:00:00\.000Z/);
  assert.deepEqual(await call('/api/orders', { product: 'book' }, { key, at: second }), first);
  assert.equal(code(await call('/api/orders', { product: 'pen' }, { key })), '422 key_reused');
  assert.equal(code(await call('/api/other-orders', { product: 'book' }, { key })), '422 key_reused');
  assert.equal(code(await call('/api/guest-orders', { product: 'book' }, { key, token: null })), '400 key_needs_login');
  assert.deepEqual(await orders(), ['book']);

  // Without a key, a transaction like the others.
  await call('/api/orders', { product: 'pen' });
  assert.equal((await call('/api/guest-orders', { product: 'pen' }, { token: null })).status, 200);
  assert.deepEqual(await orders(), ['book', 'pen', 'pen']);

  const broken = randomUUID();
  for (let i = 0; i < 2; i++) assert.equal((await call('/api/orders', { product: 'broken' }, { key: broken })).status, 500);
  const quiet = randomUUID();
  for (let i = 0; i < 2; i++) assert.equal((await call('/api/quiet-orders', {}, { key: quiet })).text, '{"nothing":true}');
  assert.deepEqual(await orders(), ['book', 'pen', 'pen', 'quiet']);
});
