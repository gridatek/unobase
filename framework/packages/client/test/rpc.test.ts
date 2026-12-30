import assert from 'node:assert/strict';
import { test } from 'node:test';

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
  const changed = [null, [''], ['x', null], [undefined], written(null), [written('')], ['x', written(null)], new Date(NaN), { a: 1 }, [['x', 'y']], NaN, [1, -Infinity], written(Infinity), () => 1];
  for (const tags of changed) await assert.rejects(get(tags), /tags.*QUERY or POST/, JSON.stringify(tags));
  await get([0, 1.5, true, 12n, 'NaN']);
  assert.deepEqual(calls.splice(0), ['/api/rpc/search', '/api/rpc/search?tags=', '/api/rpc/search?tags=&tags=x', '/api/rpc/search?tags=0&tags=1.5&tags=true&tags=12&tags=NaN']);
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
