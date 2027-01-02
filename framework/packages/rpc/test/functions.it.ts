/**
 * The calls of the SQL functions (docs/get-started/backend.md, "Endpoints"): how their arguments are read and refused,
 * what comes back, how long they may run; and `ub.db.fn`, the same calls from Node. A real server, on PostgreSQL migrated by
 * Flyway. Needs Docker.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { type Database, type RunningServer, start, startDatabase, type StartOptions } from '@unobase/testing';

let db: Database;
let server: RunningServer;
/** `ub.db.fn.<name>(args)`. Its types are tested with those of a database (framework/packages/cli/test/types.it.ts). */
const fromNode = (name: string, args?: object, at = server): Promise<unknown> => at.db.fn[name](args);
/** What the backend wrote in its log while it started, before any call. */
let startup: string[];

/** Runs `work` and gives what it wrote in the log. */
async function logged(work: () => Promise<void>): Promise<string[]> {
  const { log, warn, error } = console;
  const lines: string[] = [];
  console.log = console.warn = console.error = (...args: unknown[]) => void lines.push(args.join(' '));
  try {
    await work();
  } finally {
    Object.assign(console, { log, warn, error });
  }
  return lines;
}

before(async () => {
  db = await startDatabase();
  await db.owner.unsafe(`
    CREATE TABLE public.shades (id integer PRIMARY KEY, r integer, g integer, b integer);
    INSERT INTO public.shades VALUES (1, 10, 20, 30), (2, 11, 21, 31);
    GRANT SELECT ON public.shades TO PUBLIC;
    CREATE FUNCTION fn.shades() RETURNS SETOF public.shades STABLE LANGUAGE sql AS $$ SELECT * FROM public.shades ORDER BY id $$;
    CREATE FUNCTION fn.ratios() RETURNS TABLE (r integer, label text) STABLE LANGUAGE sql AS $$ VALUES (1, 'a'), (2, 'b') $$;
    CREATE FUNCTION fn.scores(above integer) RETURNS TABLE (score integer) STABLE LANGUAGE sql AS $$ SELECT n FROM generate_series(1, 3) n WHERE n > above $$;
    CREATE FUNCTION fn.numbers() RETURNS SETOF integer STABLE LANGUAGE sql AS $$ VALUES (1), (2) $$;
    CREATE FUNCTION fn.oddly_named() RETURNS TABLE ("the row" integer, args text) STABLE LANGUAGE sql AS $$ VALUES (1, 'a') $$;

    CREATE FUNCTION fn.codes(country char(2), countries char(2)[], flags bit(4), masks bit(4)[]) RETURNS text[] LANGUAGE sql
      AS $$ SELECT ARRAY[country::text, countries::text, flags::text, masks::text] $$;

    CREATE TYPE public.product AS (name text, price numeric(10, 2));
    CREATE TYPE public.sale AS (product public.product, quantity integer, day date);
    CREATE FUNCTION fn.packs(names text[]) RETURNS TABLE (pack public.product) STABLE LANGUAGE sql
      AS $$ SELECT CASE WHEN n <> '' THEN CAST(ROW(n, 5) AS public.product) END FROM unnest(names) n $$;
    CREATE FUNCTION fn.sold(sale public.sale) RETURNS public.sale LANGUAGE sql AS $$ SELECT sale $$;
    CREATE FUNCTION fn.sales(sales public.sale[]) RETURNS public.sale[] LANGUAGE sql AS $$ SELECT sales $$;
    CREATE FUNCTION fn.grid(cells integer[][]) RETURNS integer LANGUAGE sql AS $$ SELECT cells[2][1] $$;
    CREATE DOMAIN public.tag_list AS text[];
    CREATE DOMAIN public.options AS jsonb;
    CREATE DOMAIN public.positive AS integer CONSTRAINT positive_check CHECK (value > 0);
    CREATE DOMAIN public.stock AS public.positive;
    CREATE FUNCTION fn.domains(tags public.tag_list, options public.options, stock public.stock) RETURNS jsonb LANGUAGE sql
      AS $$ SELECT jsonb_build_array(tags, options, stock) $$;
    CREATE FUNCTION fn.documents(items jsonb[]) RETURNS jsonb LANGUAGE sql AS $$ SELECT to_jsonb(items) $$;
    CREATE DOMAIN public.blocks AS jsonb[];
    CREATE TYPE public.page AS (title text, blocks public.blocks);
    CREATE FUNCTION fn.pages(pages public.page[]) RETURNS public.page[] LANGUAGE sql AS $$ SELECT pages $$;

    CREATE FUNCTION fn.nulls(tags text[] DEFAULT '{a}', meta jsonb DEFAULT '{}', sale public.sale DEFAULT NULL, day date DEFAULT NULL)
      RETURNS boolean[] LANGUAGE sql AS $$ SELECT ARRAY[tags IS NULL, meta IS NULL, sale IS NULL, day IS NULL] $$;

    CREATE FUNCTION fn.typed(name text DEFAULT '', n integer DEFAULT 0, price numeric DEFAULT 0, ok boolean DEFAULT true,
      day date DEFAULT NULL, tags text[] DEFAULT '{}', meta jsonb DEFAULT '{}') RETURNS text LANGUAGE sql
      AS $$ SELECT concat_ws(' ', name, n, price, ok, day, tags, meta) $$;
    CREATE FUNCTION fn.moments(at timestamptz DEFAULT NULL, others timestamptz[] DEFAULT '{}') RETURNS timestamptz[] LANGUAGE sql AS $$ SELECT at || others $$;
    CREATE FUNCTION fn.planned(date_time timestamp, time_zone text) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('date_time', date_time, 'moment', date_time AT TIME ZONE time_zone) $$;
    CREATE FUNCTION fn.box(width integer, height integer) RETURNS integer LANGUAGE sql AS $$ SELECT width * height $$;
    CREATE FUNCTION fn.parse(input text) RETURNS date LANGUAGE plpgsql AS $$ BEGIN RETURN CAST(input AS date); END $$;
    CREATE FUNCTION fn.any_type(value anyelement) RETURNS text LANGUAGE sql AS $$ SELECT value::text $$;
    CREATE FUNCTION fn.deep(data jsonb) RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$;
    CREATE FUNCTION fn.endless(n integer) RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN fn.endless(n + 1); END $$;

    CREATE FUNCTION fn.search(category text DEFAULT 'all') RETURNS text STABLE LANGUAGE sql AS $$ SELECT category $$;
    COMMENT ON FUNCTION fn.search(text) IS '@method get';
    CREATE FUNCTION fn.order_of(id integer) RETURNS integer STABLE LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'No order %', id USING ERRCODE = 'P0002'; END $$;
    COMMENT ON FUNCTION fn.order_of(integer) IS E'@method get\\n@public';

    CREATE TABLE public.visits (n integer);
    CREATE FUNCTION fn.slow(seconds integer) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN INSERT INTO public.visits VALUES (seconds); PERFORM pg_sleep(seconds); RETURN seconds; END $$;
    COMMENT ON FUNCTION fn.slow(integer) IS '@public';

    CREATE FUNCTION fn.caller() RETURNS jsonb STABLE LANGUAGE sql
      AS $$ SELECT jsonb_build_object('id', ub.user_id(), 'role', current_setting('role')) $$;
    CREATE FUNCTION fn.visit(n integer) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ INSERT INTO public.visits VALUES (n) $$;

    CREATE FUNCTION fn.hint_indented() RETURNS integer STABLE LANGUAGE sql AS $$ SELECT 1 $$;
    COMMENT ON FUNCTION fn.hint_indented() IS E'Reads.\\n @method get';
    CREATE FUNCTION fn.hint_alone() RETURNS integer STABLE LANGUAGE sql AS $$ SELECT 1 $$;
    COMMENT ON FUNCTION fn.hint_alone() IS '@method';
    CREATE FUNCTION fn.hint_plural() RETURNS integer STABLE LANGUAGE sql AS $$ SELECT 1 $$;
    COMMENT ON FUNCTION fn.hint_plural() IS '@methods get';
    CREATE FUNCTION fn.hint_twice() RETURNS integer STABLE LANGUAGE sql AS $$ SELECT 1 $$;
    COMMENT ON FUNCTION fn.hint_twice() IS E'@method get\\n@method query';
    CREATE FUNCTION fn.hint_changes() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$;
    COMMENT ON FUNCTION fn.hint_changes() IS '@method get, query, post';
    CREATE FUNCTION fn.hint_unknown() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$;
    COMMENT ON FUNCTION fn.hint_unknown() IS '@method fetch PUT patch';
    CREATE FUNCTION fn.hint_json(filter jsonb, tags text[]) RETURNS integer STABLE LANGUAGE sql AS $$ SELECT 1 $$;
    COMMENT ON FUNCTION fn.hint_json(jsonb, text[]) IS '@method get, query';
    CREATE FUNCTION fn.hint_word() RETURNS integer STABLE LANGUAGE sql AS $$ SELECT 1 $$;
    COMMENT ON FUNCTION fn.hint_word() IS 'Its @method is POST: in a sentence.';`);
  startup = await logged(async () => {
    server = await start({ env: db.env(), publicRoutes: ['/api/open/:name'], configure: nodeRoutes });
  });
  token = await signup(server);
});

/** `/api/node/<name>` and, for visitors, `/api/open/<name>`: routes that call the function with `ub.db.fn`. */
const nodeRoutes: StartOptions['configure'] = (app, ub) => {
  for (const path of ['node', 'open']) {
    app.post(`/api/${path}/:name`, async (c) => c.json((await fromNode(c.req.param('name'), await c.req.json())) ?? null));
  }
  app.post('/api/visits', async (c) => {
    const { fail } = await c.req.json<{ fail: boolean }>();
    const seen = await ub.db.transaction(async (sql) => {
      await fromNode('visit', { n: 1 });
      // Refused: undoes only itself.
      await fromNode('visit', { n: 'two' }).catch(() => {});
      const [row] = await sql`SELECT count(*)::int AS n FROM ub.seen_visits()`;
      if (fail) throw new Error('undone');
      return row!.n;
    });
    return c.json(seen);
  });
};

after(async () => {
  await server?.close();
  await db?.stop();
});

let token: string;

async function signup(at: RunningServer): Promise<string> {
  const response = await fetch(`http://localhost:${at.port}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${crypto.randomUUID()}@example.com`, password: 'correct-horse-battery', name: '' }),
  });
  return response.headers.get('set-auth-token')!;
}

const request = (path: string, init: RequestInit = {}, at = server) => send(`/api/rpc/${path}`, init, at);

const send = (path: string, init: RequestInit = {}, at = server) =>
  fetch(`http://localhost:${at.port}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } });

/** The status and JSON answer of a call; `body` as it is when it's a text. */
async function call(name: string, body: unknown = {}, at = server): Promise<[status: number, body: any]> {
  const response = await request(name, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }, at);
  return [response.status, await response.json()];
}

const refused = (message: string) => [400, { error: 'invalid_input', message }];

describe('results', () => {
  test('rows with a column named r: whole, like any other', async () => {
    assert.deepEqual(await call('shades'), [200, [{ id: 1, r: 10, g: 20, b: 30 }, { id: 2, r: 11, g: 21, b: 31 }]]);
    assert.deepEqual(await call('ratios'), [200, [{ r: 1, label: 'a' }, { r: 2, label: 'b' }]]);
    assert.deepEqual(await call('oddly_named'), [200, [{ 'the row': 1, args: 'a' }]]);
  });

  test('RETURNS TABLE: rows, of one column too; SETOF a simple type: its values', async () => {
    assert.deepEqual(await call('scores', { above: 1 }), [200, [{ score: 2 }, { score: 3 }]]);
    assert.deepEqual(await call('scores', { above: 3 }), [200, []]);
    assert.deepEqual(await call('numbers'), [200, [1, 2]]);
    // A composite type: a column all the same.
    assert.deepEqual(await call('packs', { names: ['tea', ''] }), [200, [{ pack: { name: 'tea', price: 5 } }, { pack: null }]]);
  });
});

describe('arguments', () => {
  test('char(n) and bit(n): the whole value, not its first character', async () => {
    const args = { country: 'FR', countries: ['FR', 'DE'], flags: '1011', masks: ['1011', '0001'] };
    assert.deepEqual(await call('codes', args), [200, ['FR', '{FR,DE}', '1011', '{1011,0001}']]);
  });

  test('a composite type, lists of them, lists of lists, domains, json in lists: as the types say', async () => {
    const sale = { product: { name: 'tea', price: 2.5 }, quantity: 2, day: '2026-12-25' };
    assert.deepEqual(await call('sold', { sale }), [200, sale]);
    // As the client's types write numeric.
    assert.deepEqual(await call('sold', { sale: { ...sale, product: { name: 'tea', price: '2.50' } } }), [200, sale]);
    // A field left out is NULL.
    assert.deepEqual(await call('sold', { sale: { quantity: 1 } }), [200, { product: null, quantity: 1, day: null }]);
    assert.deepEqual(await call('sales', { sales: [sale, sale] }), [200, [sale, sale]]);
    assert.deepEqual(await call('sales', { sales: [] }), [200, []]);
    assert.deepEqual(await call('grid', { cells: [[1, 2], [3, 4]] }), [200, 3]);
    const domains = { tags: ['a', 'b,"c"'], options: { theme: 'dark' }, stock: 3 };
    assert.deepEqual(await call('domains', domains), [200, Object.values(domains)]);
    assert.deepEqual(await call('domains', { ...domains, options: 'dark' }), [200, [domains.tags, 'dark', 3]]);
    const items = ['tea', '1', 1, true, { a: [null] }];
    assert.deepEqual(await call('documents', { items }), [200, items]);
    // Lists of any length among them: elements, not another dimension of the list.
    assert.deepEqual(await call('documents', { items: [[1], [2, 'a'], []] }), [200, [[1], [2, 'a'], []]]);
    assert.deepEqual(await call('documents', { items: [] }), [200, []]);
    assert.deepEqual(await call('documents', { items: [null, 1] }), [200, [null, 1]]);
    assert.deepEqual(await call('documents', { items: null }), [200, null]);
    // The same in a composite type, and in a list of them.
    const pages = [{ title: 'a', blocks: [[1, ['b "c"\\\n']], '1', null, {}] }, { title: 'b', blocks: [] }, { title: 'c', blocks: null }];
    assert.deepEqual(await call('pages', { pages }), [200, pages]);
    // Its numbers too are as they were sent.
    const exact = await request('documents', { method: 'POST', body: '{"items": [9007199254740993, [1.10]]}' });
    assert.equal(await exact.text(), '[9007199254740993, [1.10]]');
  });

  test('a date and time says its time zone: refused without, never guessed; answered in UTC', async () => {
    const zone = ' must be a date and time with its time zone, such as 2026-12-30T09:00Z';
    // What a form's fields give.
    for (const at of ['2026-12-30T09:00', '2026-12-30']) {
      assert.deepEqual(await call('moments', { at }), refused(`at${zone}`));
      assert.deepEqual(await call('moments', { others: ['2026-12-30T09:00Z', at] }), refused(`others.1${zone}`));
    }
    const nine = '2026-12-30T09:00:00+00:00';
    assert.deepEqual(await call('moments', { at: '2026-12-30T10:00+01:00', others: ['2026-12-30T09:00:00.000Z', null] }), [200, [nine, nine, null]]);
  });

  test('a date and time as on the clock (timestamp) is kept as it is: refused with a time zone, which would be dropped', async () => {
    const time_zone = 'Europe/Paris';
    assert.deepEqual(await call('planned', { date_time: '2026-12-30T09:00', time_zone }), [200, { date_time: '2026-12-30T09:00:00', moment: '2026-12-30T08:00:00+00:00' }]);
    for (const date_time of ['2026-12-30T08:00:00Z', '2026-12-30T09:00+01:00']) {
      assert.deepEqual(await call('planned', { date_time, time_zone }), refused('date_time must be a date and time without a time zone, such as 2026-12-30T09:00'));
    }
  });

  test('null is NULL, whatever the type; left out, the default', async () => {
    assert.deepEqual(await call('nulls', { tags: null, meta: null, sale: null, day: null }), [200, [true, true, true, true]]);
    assert.deepEqual(await call('nulls'), [200, [false, false, true, true]]);
  });

  test('another JSON type than its own: refused, with its name', async () => {
    const refusals: [args: object, message: string][] = [
      [{ name: { first: 'Ada' } }, 'name must be string'],
      [{ name: ['Ada'] }, 'name must be string'],
      [{ name: 12 }, 'name must be string'],
      [{ name: true }, 'name must be string'],
      [{ day: 20261225 }, 'day must be string'],
      [{ n: true }, 'n must be number'],
      [{ n: [1] }, 'n must be number'],
      [{ ok: 1 }, 'ok must be boolean'],
      [{ tags: 'a' }, 'tags must be array'],
      [{ tags: '{a}' }, 'tags must be array'],
      [{ tags: { a: 1 } }, 'tags must be array'],
      [{ tags: ['a', { b: 1 }] }, 'tags.1 must be string'],
      [{ tags: ['a', ['b']] }, 'tags.1 must be string'],
      [{ tags: [['a'], 'b'] }, 'tags.1 must be array'],
    ];
    for (const [args, message] of refusals) assert.deepEqual(await call('typed', args), refused(message), JSON.stringify(args));
    assert.deepEqual(await call('sold', { sale: '(tea,2)' }), refused('sale must be object'));
    assert.deepEqual(await call('sold', { sale: [] }), refused('sale must be object'));
    assert.deepEqual(await call('sales', { sales: [{ quantity: 1 }, { product: { name: 3 } }] }), refused('sales.1.product.name must be string'));
    // A field it doesn't have, misspelled for example, isn't dropped in silence.
    assert.deepEqual(await call('sold', { sale: { product: null, qty: 2 } }), refused('sale.qty is unknown'));
    assert.deepEqual(await call('sold', { sale: { constructor: 2 } }), refused('sale.constructor is unknown'));

    const [status, text] = await call('typed', { name: 'Ada', n: 1, price: '1.10', ok: false, day: '2026-12-25', tags: ['a'], meta: 'any' });
    assert.deepEqual([status, text], [200, 'Ada 1 1.10 f 2026-12-25 {a} "any"']);
    // A number as a text: what JavaScript can't hold exactly.
    assert.deepEqual(await call('typed', { price: '9007199254740993.1' }), [200, ' 0 9007199254740993.1 t {} {}']);
  });

  test("a value PostgreSQL can't read: its message, with the argument's name", async () => {
    assert.deepEqual(await call('box', { width: 3, height: 'tall' }), refused('height: invalid input syntax for type integer: "tall"'));
    assert.deepEqual(await call('box', { width: 2.5, height: 1 }), refused('width: invalid input syntax for type integer: "2.5"'));
    assert.deepEqual(await call('sales', { sales: [{ day: 'soon' }] }), refused('sales: invalid input syntax for type date: "soon"'));
    // A domain's constraint, with its name.
    const [status, body] = await call('domains', { tags: [], options: {}, stock: -1 });
    assert.deepEqual([status, body.error, body.constraint], [400, 'invalid_input', 'positive_check']);
    assert.match(body.message, /^stock: value for domain/);
    // The function's own, on a value that is right for its argument.
    assert.deepEqual(await call('parse', { input: 'soon' }), refused('invalid input syntax for type date: "soon"'));
    assert.deepEqual(await call('box', '{"width": 1'), refused('invalid input syntax for type json'));
    // The body itself, whichever argument it is in: no name rather than another one's.
    assert.deepEqual(await call('typed', '{"n": 1, "price": 1e999999}'), refused('value overflows numeric format'));
    assert.deepEqual(await call('typed', { n: 1, name: 'a\0b' }), refused('unsupported Unicode escape sequence'));
  });

  test('nested too deeply: the body is refused; a function that calls itself for ever is a bug, logged', async () => {
    const deep = (n: number) => `{"data":${'['.repeat(n)}${']'.repeat(n)}}`;
    assert.deepEqual(await call('deep', deep(1000)), [200, 1]);
    const lines = await logged(async () => {
      assert.deepEqual(await call('deep', deep(200_000)), [400, { error: 'invalid_body', message: 'The request body is nested too deeply' }]);
      // PostgreSQL's lists have six levels at most.
      assert.deepEqual(await call('grid', deep(200_000).replace('data', 'cells')), refused('cells.0.0.0.0.0.0 must be number'));
      assert.deepEqual(await call('documents', deep(200_000).replace('data', 'items')), [400, { error: 'invalid_body', message: 'The request body is nested too deeply' }]);
    });
    assert.deepEqual(lines, []);
    const endless = await logged(async () => assert.equal((await call('endless', { n: 1 }))[0], 500));
    assert.match(endless.join('\n'), /POST \/api\/rpc\/endless failed \(request \w+\): .*stack depth limit exceeded/);
  });

  test('GET: a parameter that is no list is given once; an unknown one is refused, whatever its name', async () => {
    const get = async (query: string) => {
      const response = await request(`search?${query}`);
      return [response.status, await response.json()];
    };
    assert.deepEqual(await get('category=tea'), [200, 'tea']);
    assert.deepEqual(await get('category=tea&category=coffee'), refused('category must be given once'));
    assert.deepEqual(await get('__proto__=tea'), [400, { error: 'unknown_argument', message: 'Unknown argument(s): __proto__' }]);
  });
});

test("GET's errors: kept by no shared cache for a user, apart by session, as its answers", async () => {
  const headers = async (path: string, init: RequestInit = {}, at = server) => {
    const response = await request(path, init, at);
    return [response.status, response.headers.get('cache-control'), response.headers.get('vary')];
  };
  const vary = 'Cookie, Authorization';
  assert.deepEqual(await headers('search'), [200, 'private', vary]);
  assert.deepEqual(await headers('order_of?id=5'), [404, 'private', vary]);
  assert.deepEqual(await headers('order_of?id=x'), [400, 'private', vary]);
  assert.deepEqual(await headers('no_such'), [404, 'private', vary]);
  assert.deepEqual(await headers('box'), [405, 'private', vary]);
  assert.deepEqual(await headers('order_of?id=5', { headers: { Authorization: '' } }), [404, null, vary]);
  // Not the other methods, which no cache keeps.
  assert.deepEqual(await headers('box', { method: 'POST' }), [400, null, null]);
  // Next to the one of cross-origin requests.
  const cors = await start({ env: { ...db.env(), 'frontends.web.url': 'http://localhost:10100', 'frontends.dashboard.url': 'https://other.example.com' } });
  try {
    assert.deepEqual(await headers('search', {}, cors), [200, 'private', `Origin, ${vary}`]);
    assert.deepEqual(await headers('order_of?id=5', {}, cors), [404, 'private', `Origin, ${vary}`]);
  } finally {
    await cors.close();
  }
});

describe('how long a function may run', () => {
  const visits = async () => (await db.owner`SELECT count(*)::int AS n FROM public.visits`)[0]!.n;
  const running = async () =>
    (await db.owner`SELECT count(*)::int AS n FROM pg_stat_activity WHERE state = 'active' AND query LIKE '%"slow"%' AND pid <> pg_backend_pid()`)[0]!.n;

  test('past function-timeout-seconds: stopped, nothing changed, said in the log', async () => {
    const hasty = await start({ env: { ...db.env(), 'function-timeout-seconds': '1' } });
    let number: string | undefined;
    try {
      const began = performance.now();
      const lines = await logged(async () => {
        const [status, { requestId, ...body }] = await call('slow', { seconds: 20 }, hasty);
        assert.deepEqual([status, body], [504, { error: 'timeout', message: 'slow took more than 1 second: it was stopped, and changed nothing' }]);
        number = requestId;
      });
      assert.ok(performance.now() - began < 5000);
      assert.deepEqual(lines, [
        `Unobase: fn.slow (request ${number}) took more than 1 second (function-timeout-seconds): make it faster, or a background job (https://github.com/gridatek/unobase/blob/main/docs/features/jobs.md)`,
      ]);
      assert.equal(await visits(), 0);
      // The connection's next call has the whole time again, as the others of the backend.
      assert.equal((await call('search', {}, hasty))[0], 405);
      assert.deepEqual(await call('box', { width: 1, height: 1 }, hasty), [200, 1]);
    } finally {
      await hasty.close();
    }
  });

  test('its caller gone: stopped too, and those waiting for a connection never start', async () => {
    const small = await start({ env: { ...db.env(), 'db.pool-size': '2' } });
    try {
      const lines = await logged(async () => {
        const leave = new AbortController();
        const calls = Array.from({ length: 6 }, () =>
          fetch(`http://localhost:${small.port}/api/rpc/slow`, { method: 'POST', body: '{"seconds":20}', signal: leave.signal }),
        );
        while ((await running()) < 2) await sleep(20);
        leave.abort();
        assert.deepEqual((await Promise.allSettled(calls)).map((result) => result.status), Array(6).fill('rejected'));
        const began = performance.now();
        assert.equal((await fetch(`http://localhost:${small.port}/api/health`)).status, 200);
        // Health can answer on its own connection before PostgreSQL processes both cancellations.
        while ((await running()) > 0) {
          assert.ok(performance.now() - began < 3000, 'a cancelled call is still running');
          await sleep(20);
        }
        assert.ok(performance.now() - began < 3000, `the connections came back after ${performance.now() - began} ms`);
      });
      assert.equal(await visits(), 0);
      assert.deepEqual(lines, [], 'nobody made a mistake: nothing to say');
      assert.deepEqual(await call('box', { width: 2, height: 2 }, small), [200, 4]);
    } finally {
      await small.close();
    }
  });
});

describe('ub.db.fn: the same functions, from Node', () => {
  /** The status and JSON answer of a route of the project's. */
  const route = async (path: string, body: unknown = {}, init: RequestInit = {}): Promise<[status: number, body: any]> => {
    const response = await send(path, { method: 'POST', body: JSON.stringify(body), ...init });
    return [response.status, await response.json()];
  };
  const visits = async () => (await db.owner`SELECT n FROM public.visits`).map(({ n }) => n);

  test('the results of /api/rpc, and its refusals', async () => {
    const sale = { product: { name: 'Tea', price: 4.5 }, quantity: 2, day: '2026-12-26' };
    for (const [name, args, status] of [
      ['shades', {}, 200],
      ['ratios', {}, 200],
      ['codes', { country: 'FR', countries: ['FR', 'DE'], flags: '1011', masks: ['1011', '0001'] }, 200],
      ['sold', { sale }, 200],
      ['sales', { sales: [sale, sale] }, 200],
      ['documents', { items: [{ a: 1 }, [1, 2], 'text', null] }, 200],
      ['typed', { name: 'Tea', n: 2, price: 1.5, ok: false, day: '2026-12-26', tags: ['a', 'b'], meta: { a: [1] } }, 200],
      ['nulls', { tags: null }, 200],
      ['nulls', {}, 200],
      // Its @method is GET: that is for /api/rpc, whose answer isn't compared.
      ['search', { category: 'tea' }, 200],
      ['box', { width: 2 }, 400],
      ['box', { width: 2, height: 3, depth: 4 }, 400],
      ['box', { width: 2, height: true }, 400],
      ['parse', { input: 'soon' }, 400],
      ['typed', { day: 'soon' }, 400],
      ['order_of', { id: 7 }, 404],
    ] as const) {
      const answer = await route(`/api/node/${name}`, args);
      const reads = name === 'search' || name === 'order_of';
      const same = reads ? await (await request(`${name}?${new URLSearchParams(Object.entries(args).map(([k, v]) => [k, String(v)]))}`)).json() : (await call(name, args))[1];
      assert.deepEqual(answer, [status, same], `${name} ${JSON.stringify(args)}`);
    }
  });

  test('nothing for a void function; an argument left out when it is undefined; a Date is its text', async () => {
    await server.db.asSystem(async () => {
      assert.equal(await fromNode('visit', { n: 3 }), undefined);
      assert.equal(await fromNode('search', { category: undefined }), 'all');
      assert.equal(await fromNode('search'), 'all');
      assert.equal(await fromNode('search', { category: new Date(0) }), '1970-01-01T00:00:00.000Z');
    });
    assert.deepEqual(await visits(), [3]);
    await db.owner`DELETE FROM public.visits`;
  });

  test('as the caller: the user, or a visitor, whom the route let in; the application in asSystem', async () => {
    const [, user] = await route('/api/node/caller');
    assert.match(user.id, /^[0-9a-f-]{36}$/);
    assert.equal(user.role, 'ub_caller');
    // Without @public: that is for /api/rpc.
    assert.equal((await request('caller', { method: 'POST', body: '{}', headers: { Authorization: '' } })).status, 401);
    assert.deepEqual(await route('/api/open/caller', {}, { headers: { Authorization: '' } }), [200, { id: null, role: 'ub_caller' }]);
    assert.deepEqual(await server.db.asSystem(() => fromNode('caller')), { id: null, role: 'none' });
    await assert.rejects(fromNode('caller'), /ub\.db\.fn\.caller\(\) .*nobody is calling.*ub\.db\.asSystem/);
  });

  test('in a transaction: part of it, kept with the change or not at all', async () => {
    await db.owner`CREATE FUNCTION ub.seen_visits() RETURNS SETOF public.visits LANGUAGE sql SECURITY DEFINER AS 'SELECT * FROM public.visits'`;
    await db.owner`GRANT EXECUTE ON FUNCTION ub.seen_visits() TO ub_caller`;
    const lines = await logged(async () => assert.equal((await route('/api/visits', { fail: true }))[0], 500));
    assert.match(lines.join('\n'), /undone/);
    assert.deepEqual(await visits(), []);
    assert.deepEqual(await route('/api/visits'), [200, 1]);
    assert.deepEqual(await visits(), [1]);
    await db.owner`DELETE FROM public.visits`;
  });

  test('a function added while the backend runs (dev mode): there, in a transaction too, which holds the only connection of the pool', async () => {
    const dev = await start({ settings: { ...db.env(), 'db.pool-size': '1' }, env: { UB_DEV_MODE: 'true' } });
    try {
      await db.owner`CREATE FUNCTION fn.added() RETURNS integer LANGUAGE sql AS 'SELECT 42'`;
      // As a migration does: its row in the history.
      await db.owner`UPDATE public.flyway_schema_history SET installed_on = now()`;
      await sleep(1100);
      assert.equal(await dev.db.asUser(null, () => fromNode('added', {}, dev)), 42);
    } finally {
      await dev.close();
    }
  });

  test("a function that isn't there: a mistake of the code, a 500 whose log names it", async () => {
    const lines = await logged(async () => assert.equal((await route('/api/node/nothing'))[0], 500));
    assert.match(lines.join('\n'), /ub\.db\.fn\.nothing\(\): there is no fn\.nothing/);
  });

  test('without the rpc feature: which one it needs', async () => {
    const { 'auth.secret': _secret, ...env } = db.env();
    const without = await start({ env, features: [] });
    try {
      await assert.rejects(fromNode('caller', {}, without), /ub\.db\.fn\.caller\(\) needs the rpc feature/);
    } finally {
      await without.close();
    }
  });
});

test('at startup, before any call, the log says what is exposed, what is open, and which hints are none', async () => {
  assert.match(startup.join('\n'), /^Unobase: exposing \d+ function\(s\) at \/api\/rpc: \[.*\bbox\b.*\]; without a login: \[hello, order_of, slow\]$/m);
  const none = (name: string, line: string) =>
    `Unobase: fn.${name}: "${line}" is not the hint: write @method and its methods (@method get, post), at the start of its line; the function answers POST`;
  assert.deepEqual(startup.filter((line) => /fn\.(hint_|any_type)/.test(line)).sort(), [
    'Unobase: fn.any_type is not exposed (value has the pseudo-type anyelement)',
    none('hint_alone', '@method'),
    ...['get', 'query'].map((method) => `Unobase: fn.hint_changes: @method ${method}: GET and QUERY only read, so the function must be STABLE or IMMUTABLE`),
    none('hint_indented', ' @method get'),
    'Unobase: fn.hint_json: @method get: its arguments come from the query string (text, numbers, booleans, dates, uuids, enums, arrays of them), not filter jsonb: QUERY takes a JSON body',
    none('hint_plural', '@methods get'),
    'Unobase: fn.hint_twice: @method is written 2 times: keep one; until then, the function answers POST',
    'Unobase: fn.hint_unknown: @method fetch: not a method (get, query, post, put, patch, delete)',
  ]);
  // The other methods of the same hint are answered.
  for (const [name, methods] of [['hint_changes', 'POST'], ['hint_unknown', 'PUT, PATCH'], ['hint_json', 'QUERY']] as const) {
    assert.equal((await request(name, { method: 'DELETE', body: '{}' })).headers.get('Allow'), methods, name);
  }
});
