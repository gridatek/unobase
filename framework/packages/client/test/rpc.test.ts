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
  for (const tags of [null, [''], ['x', null]]) await assert.rejects(get(tags), /tags.*QUERY or POST/);
  assert.deepEqual(calls, ['/api/rpc/search', '/api/rpc/search?tags=', '/api/rpc/search?tags=&tags=x']);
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
