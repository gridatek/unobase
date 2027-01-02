import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

import { createClient } from '../dist/index.js';

test('GET keeps omitted arguments and empty lists distinct, and refuses values it would change', async () => {
  const calls: string[] = [];
  const client = createClient({
    fetch: async (url) => {
      calls.push(String(url));
      return Response.json([]);
    },
  });
  const get = (tags: unknown) => client.rpc('search', { tags }, { method: 'GET' });
  await get(undefined);
  await get([]);
  await get(['', 'x']);
  // As JSON writes them: a value of a class too, and a date that isn't one is null.
  const written = (json: unknown) => ({ toJSON: () => json });
  const changed = [null, [''], ['x', null], [undefined], written(null), [written('')], ['x', written(null)], new Date(NaN), { a: 1 }, [['x', 'y']], NaN, [1, -Infinity], written(Infinity)];
  for (const tags of changed) await assert.rejects(get(tags), /tags.*QUERY or POST/, JSON.stringify(tags));
  await assert.rejects(get(NaN), /but for NaN, Infinity and an invalid Date/);
  await get([0, 1.5, true, 12n, 'NaN']);
  assert.deepEqual(calls.splice(0), ['/api/rpc/search', '/api/rpc/search?tags=', '/api/rpc/search?tags=&tags=x', '/api/rpc/search?tags=0&tags=1.5&tags=true&tags=12&tags=NaN']);

  // The same values as with the other methods: a toJSON() is told its name, or its place in the list.
  await get(() => 'no JSON: left out');
  assert.deepEqual(calls.splice(0), ['/api/rpc/search']);
  const keyed = { toJSON: (key: string) => `key ${key}` };
  await get([keyed, keyed]);
  await get(keyed);
  assert.deepEqual(calls, ['/api/rpc/search?tags=key+0&tags=key+1', '/api/rpc/search?tags=key+tags']);
  await assert.rejects(get([{ toJSON: (key: string) => (key === '0' ? '' : 'x') }]), /tags.*QUERY or POST/);
});

test("Temporal's values are sent as the API reads them: a moment in UTC, whatever its time zone", async () => {
  const sent: string[] = [];
  const client = createClient({
    fetch: async (url, init) => {
      sent.push(init?.body === undefined ? decodeURIComponent(String(url).split('?')[1]!) : String(init.body));
      return Response.json(null);
    },
  });
  const nine = Temporal.PlainDateTime.from('2026-12-30T09:00').toZonedDateTime('Europe/Paris');
  const values = { at: nine, all: [nine, nine.toInstant()], trip: { leaves: nine }, day: nine.toPlainDate(), text: 'as it is' };
  const moment = '2026-12-30T08:00:00Z';
  const written = { at: moment, all: [moment, moment], trip: { leaves: moment }, day: '2026-12-30', text: 'as it is' };
  await client.rpc('book', values);
  await client.post('/api/bookings', values);
  assert.deepEqual(sent.map((body) => JSON.parse(body)), [written, written]);

  // In a query string too, a Date as in JSON.
  await client.rpc('list', { at: nine, all: [nine, nine], day: values.day, date: new Date(nine.epochMilliseconds) }, { method: 'GET' });
  assert.equal(sent[2], `at=${moment}&all=${moment}&all=${moment}&day=2026-12-30&date=2026-12-30T08:00:00.000Z`);
  // Without its time zone, it stays so: the API refuses it.
  await client.rpc('book', { at: nine.toPlainDateTime() });
  assert.equal(sent[3], '{"at":"2026-12-30T09:00:00"}');
});

test('a body with getters: each is read once, and its value is the one sent', async () => {
  let sent = '';
  const client = createClient({
    fetch: async (_url, init) => {
      sent = String(init?.body);
      return Response.json(null);
    },
  });
  let reads = 0;
  const next = () => Temporal.ZonedDateTime.from('2026-12-30T09:00[Europe/Paris]').add({ hours: reads++ });
  const trip = { get leaves() { return next(); } };
  await client.rpc('book', { get at() { return next(); }, trips: [trip], text: 'x' });
  assert.equal(sent, '{"at":"2026-12-30T08:00:00Z","trips":[{"leaves":"2026-12-30T09:00:00Z"}],"text":"x"}');
  assert.equal(reads, 2);

  // In a list too, and only the getters that JSON reads.
  const list = Object.defineProperty(['', 'last'], 0, { get: next, enumerable: true });
  const hidden = { get: () => assert.fail('JSON does not read it'), enumerable: true };
  const quiet = Object.defineProperties({ get at() { return next(); } }, { [Symbol('own')]: hidden, [Symbol.toStringTag]: hidden, secret: { ...hidden, enumerable: false } });
  await client.rpc('book', { list, quiet });
  assert.equal(sent, '{"list":["2026-12-30T10:00:00Z","last"],"quiet":{"at":"2026-12-30T11:00:00Z"}}');
  assert.equal(reads, 4);
});

test('a body is written as JSON.stringify does, whatever its getters do', async () => {
  let sent = '';
  const client = createClient({
    fetch: async (_url, init) => {
      sent = String(init?.body);
      return Response.json(null);
    },
  });
  const day = (n: number) => new Date(Date.UTC(2026, 0, n));
  const fail = { get: () => assert.fail('JSON does not read it'), enumerable: true };
  // Each made anew: a getter changes what it is in.
  const bodies: Record<string, () => object> = {
    'changes a date before it': () => {
      const at = day(1);
      return { at, get next() { at.setUTCDate(2); return at; } };
    },
    'adds to its list': () => {
      const list: unknown[] = [0, 'last'];
      return Object.defineProperty(list, 0, { get: () => list.push('added'), enumerable: true });
    },
    'a list without its iterator': () => Object.defineProperties([1, 2], { 0: { get: () => 'x' }, [Symbol.iterator]: fail }),
    'removes a property after it': () => ({ get a(): number { delete (this as { b?: number }).b; return 1; }, b: 2, c: 3 }),
    'gives an object with its own': () => ({ get a() { return { get b() { return [day(3), undefined, () => 1]; }, toJSON: undefined }; } }),
    'gives what JSON must not look at': () => ({ get a() { return Object.defineProperty({ b: 1 }, Symbol.toStringTag, fail); } }),
    'is frozen, of a class with private fields': () => Object.freeze(new (class { #n = 5; at = day(4); constructor() { Object.defineProperty(this, 'n', { get: () => this.#n, enumerable: true }); } })()),
  };
  for (const [name, body] of Object.entries(bodies)) {
    await client.post('/api/any', body());
    assert.equal(sent, JSON.stringify(body()), name);
  }
  const once = { get at() { delete (this as { at?: unknown }).at; return Temporal.ZonedDateTime.from('2026-12-30T09:00[Europe/Paris]'); } };
  await client.post('/api/any', once);
  assert.equal(sent, '{"at":"2026-12-30T08:00:00Z"}');
  // A getter that comes while the body is written, and an object whose every read counts.
  let hour = 9;
  const at = { get: () => Temporal.PlainDateTime.from({ year: 2026, month: 12, day: 30, hour: hour++ }).toZonedDateTime('Europe/Paris'), enumerable: true };
  const late: object = { first: { toJSON: () => (Object.defineProperty(late, 'at', at), 1) }, at: null };
  await client.post('/api/any', late);
  assert.equal(sent, '{"first":1,"at":"2026-12-30T08:00:00Z"}');
  await client.post('/api/any', new Proxy({ at: null }, { get: (_, name) => (name === 'at' ? at.get() : undefined) }));
  assert.equal(sent, '{"at":"2026-12-30T09:00:00Z"}');
  // What JSON writes by what it is, not by its properties.
  const kept = { boxed: [Object(5), Object('five'), Object(false)], raw: (JSON as unknown as { rawJSON(text: string): unknown }).rawJSON('12345678901234567890') };
  await client.post('/api/any', kept);
  assert.equal(sent, '{"boxed":[5,"five",false],"raw":12345678901234567890}');
  await assert.rejects(async () => client.post('/api/any', { big: Object(1n) }), TypeError);

  const circle = { get self(): unknown { return circle; } };
  await assert.rejects(async () => client.post('/api/any', circle), /circular/);
});

/** A client, and the last request it sent: its query, or its body. */
function sending() {
  const last = { sent: '' };
  const client = createClient({
    fetch: async (url, init) => {
      last.sent = init?.body === undefined ? String(url).slice('/api/rpc/any'.length) : String(init.body);
      return Response.json(null);
    },
  });
  return { client, last };
}

test('GET sends a number as JSON writes it, past what a JavaScript number holds too', async () => {
  const { client, last } = sending();
  const { rawJSON } = JSON as unknown as { rawJSON(text: string): unknown };
  const args = { id: rawJSON('9007199254740993'), ids: [rawJSON('1e400'), rawJSON('1.10'), -0, 1e21, 0.1] };
  await client.rpc('any', args);
  assert.equal(last.sent, '{"id":9007199254740993,"ids":[1e400,1.10,0,1e+21,0.1]}');
  await client.rpc('any', args, { method: 'GET' });
  assert.equal(last.sent, '?id=9007199254740993&ids=1e400&ids=1.10&ids=0&ids=1e%2B21&ids=0.1');
});

test('GET keeps every digit of boxed bigints, including those of another window', async () => {
  const { client, last } = sending();
  const args = { id: Object(9007199254740993n), ids: [Object(0n), runInNewContext('Object(-9007199254740993n)')] };
  await client.rpc('any', args, { method: 'GET' });
  assert.equal(last.sent, '?id=9007199254740993&ids=0&ids=-9007199254740993');
  await assert.rejects(client.rpc('any', args), TypeError);
});

test('a class can inherit a boxed value or define its own valueOf without being a box', async () => {
  const { client, last } = sending();
  class Price extends Number {
    override valueOf() { return 7; }
  }
  class Trip {
    seats = 2;
    valueOf(): never { assert.fail('JSON does not call this'); }
  }
  const abroad = runInNewContext('new (class Price extends Number {})(3)') as object;
  await client.post('/api/any', { price: new Price(5), trip: new Trip(), abroad });
  assert.equal(last.sent, '{"price":7,"trip":{"seats":2},"abroad":3}');

  const proxy: object = new Proxy(new Trip(), { getPrototypeOf: () => proxy });
  await client.post('/api/any', { proxy });
  assert.equal(last.sent, '{"proxy":{"seats":2}}');
});

test('GET refuses arguments that JSON does not write as an object: the function would get none, and its defaults', async () => {
  const { client, last } = sending();
  for (const root of [5, true, null, 'text', [], [1], undefined]) {
    await assert.rejects(client.rpc('any', { a: 1, toJSON: () => root }, { method: 'GET' }), /arguments.*object/, String(root));
  }
  assert.equal(last.sent, '');
  await client.rpc('any', { toJSON: () => ({ a: 1 }) }, { method: 'GET' });
  assert.equal(last.sent, '?a=1');
});

test("a value of another window (an iframe's) is written as JSON does", async () => {
  const { client, last } = sending();
  const code = `({
    boxed: [Object(5), Object(false), Object('word'), Object.assign(Object(6), { more: 1 })],
    plain: { list: [1, { a: null }], date: new Date(0), map: new Map([[1, 2]]) },
    tagged: Object.defineProperty(Object(7), Symbol.toStringTag, { value: 'Mine' }),
    named: Object.defineProperty({ a: 1 }, Symbol.toStringTag, { value: 'Number' }),
  })`;
  const body = runInNewContext(code) as object;
  await client.post('/api/any', body);
  assert.equal(last.sent, JSON.stringify(body));
  await assert.rejects(client.post('/api/any', runInNewContext('({ big: Object(1n) })') as object), { name: 'TypeError' });

  // Nothing more is read than by JSON: a strict proxy refuses what it doesn't have.
  const strict = (of: object) =>
    new Proxy(of, { get: (object, name) => (name in object || name === 'toJSON' ? Reflect.get(object, name) : assert.fail(`read ${String(name)}`)) });
  await client.post('/api/any', strict({ a: 1, of: strict(new (class Trip { seats = 2; })()), list: strict([3]) }));
  assert.equal(last.sent, '{"a":1,"of":{"seats":2},"list":[3]}');
});

test("an error the backend's log says more of: the request's number", async () => {
  const answers = [{ error: 'internal_error', message: 'Internal error', requestId: '6f1b2f3e9a04' }, { error: 'function_error', message: 'Out of stock' }];
  const client = createClient({ fetch: async () => Response.json(answers.shift(), { status: 500, headers: { 'X-Request-Id': '6f1b2f3e9a04' } }) });
  await assert.rejects(client.rpc('place_order'), { name: 'UnobaseError', code: 'internal_error', requestId: '6f1b2f3e9a04' });
  // Not when the message says it all: nothing to look for in the log.
  await assert.rejects(client.rpc('place_order'), { code: 'function_error', requestId: undefined });
});

test('too many calls: the error says in how many seconds to try again', async () => {
  const body = { error: 'too_many_requests', message: 'Too many calls: try again in 12 seconds', retryAfter: 12 };
  const client = createClient({ fetch: async () => Response.json(body, { status: 429 }) });
  await assert.rejects(client.rpc('contact'), { status: 429, code: 'too_many_requests', retryAfter: 12 });
});

test('a key makes a call that can be sent again: its header, with rpc and on your own routes', async () => {
  const sent: (string | null)[] = [];
  const client = createClient({
    fetch: async (_url, init) => {
      sent.push(new Headers(init?.headers).get('Idempotency-Key'));
      return Response.json(null);
    },
  });
  await client.rpc('place_order', { product: 'book' }, { key: 'a' });
  await client.post('/api/orders', { product: 'book' }, { key: 'b' });
  await client.send('DELETE', '/api/orders/1', undefined, { key: 'c', headers: { 'X-Mine': '1' } });
  await client.rpc('place_order', { product: 'book' });
  assert.deepEqual(sent, ['a', 'b', 'c', null]);
});
