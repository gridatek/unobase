// The values JSON can't carry, read where the generated map says (docs/database/types.md): the same as the backend's.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { endpointShape, readJson, type Values, writeJson, writeValue } from '../src/values.ts';

test('dates and times: Temporal values where the shape says, nulls kept, everything else as JSON gives it', () => {
  const text = JSON.stringify([
    {
      id: 'a',
      at: '2026-12-18T14:32:40.038123+00:00',
      note: '2026-12-18',
      ends: null,
      place: { name: 'x', day: '2026-12-19' },
      days: ['2026-12-18', null],
      local: '2026-12-18T14:32:40.5',
      clock: '14:32:40',
      span: 'P1DT2H',
    },
  ]);
  const shape = [{ at: 'instant', ends: 'instant', place: { day: 'date' }, days: ['date'], local: 'dateTime', clock: 'time', span: 'duration' }] as const;
  const [row] = readJson(text, shape) as Record<string, any>[];
  assert.ok(row!.at instanceof Temporal.Instant);
  assert.equal(row!.at.toString(), '2026-12-18T14:32:40.038123Z');
  assert.equal(row!.note, '2026-12-18', 'not in the shape: a string');
  assert.equal(row!.ends, null);
  assert.equal(row!.place.name, 'x');
  assert.ok(row!.place.day instanceof Temporal.PlainDate);
  assert.deepEqual(row!.days.map(String), ['2026-12-18', 'null']);
  assert.ok(row!.local instanceof Temporal.PlainDateTime);
  assert.ok(row!.clock instanceof Temporal.PlainTime);
  assert.ok(row!.span instanceof Temporal.Duration);
  assert.equal(row!.span.toString(), 'P1DT2H');
});

test("numeric: its exact text, from /api/rpc's numbers or an endpoint's strings; bigint: a number, an error past 2^53", () => {
  const text = '{"amount": 12345678901234567.890, "price": 19.990, "text": "19.99", "big": 9007199254740991, "n": 1.5, "nested": [{"m": 2}]}';
  const read = readJson(text, { amount: 'decimal', price: 'decimal', text: 'decimal', big: 'bigint' }) as Record<string, unknown>;
  assert.deepEqual(read, { amount: '12345678901234567.890', price: '19.990', text: '19.99', big: 9007199254740991, n: 1.5, nested: [{ m: 2 }] });
  assert.throws(
    () => readJson('{"big": 9007199254740993}', { big: 'bigint' }),
    /9007199254740993 is past 2\^53: a number can't hold it exactly\. Cast it to text in SQL/,
  );
});

test("PostgreSQL's own forms: intervals signed per part, years past 9999 or before 1, infinity an error", () => {
  const read = readJson('["P-1DT-2H", "PT-0.5S"]', ['duration']) as Temporal.Duration[];
  assert.deepEqual(read.map(String), ['-P1DT2H', '-PT0.5S']);
  assert.throws(() => readJson('["P1DT-2H"]', ['duration']), /interval P1DT-2H: its parts have different signs, which no Temporal\.Duration holds/);
  assert.equal(String(readJson('"10000-01-01"', 'date')), '+010000-01-01');
  assert.equal(String(readJson('"0044-03-15 BC"', 'date')), '-000043-03-15');
  assert.throws(() => readJson('"infinity"', 'instant'), /infinity: no Temporal value is infinite/);
});

test('no shape: JSON as it is; no text: undefined', () => {
  assert.deepEqual(readJson('{"at": "2026-12-18", "n": 12345678901234567.890}'), { at: '2026-12-18', n: 12345678901234568 });
  assert.equal(readJson(''), undefined);
});

test("an endpoint's shape: by its method and path template, with or without a query", () => {
  const values: Values = {
    functions: {},
    endpoints: { 'GET /custom/projects/{id}': { created_at: 'instant' }, 'GET /custom/stats': { since: 'instant' } },
  };
  assert.deepEqual(endpointShape(values, 'GET', '/custom/projects/42'), { created_at: 'instant' });
  assert.deepEqual(endpointShape(values, 'GET', '/custom/stats?days=7'), { since: 'instant' });
  assert.equal(endpointShape(values, 'POST', '/custom/stats'), undefined);
  assert.equal(endpointShape(values, 'GET', '/custom/projects/42/files'), undefined);
  assert.equal(endpointShape(undefined, 'GET', '/custom/stats'), undefined);
});

test("Temporal values sent: their text as PostgreSQL reads it, as core's pool sends them", () => {
  const body = {
    span: Temporal.Duration.from('-PT2H'),
    long: Temporal.Duration.from({ days: -1, hours: -2, minutes: -30 }),
    ahead: Temporal.Duration.from('P1DT2H'),
    caesar: Temporal.PlainDate.from('-000043-03-15'),
    far: Temporal.PlainDate.from('+010000-01-01'),
    day: Temporal.PlainDate.from('2026-12-18'),
    old: Temporal.PlainDateTime.from('-000043-03-15T12:00'),
    at: Temporal.Instant.from('-000043-03-15T12:00:00Z'),
    now: Temporal.Instant.from('2026-12-18T14:32:40.038123Z'),
    zoned: Temporal.ZonedDateTime.from('2026-12-18T15:32:40+01:00[Europe/Paris]'),
    list: [Temporal.PlainDate.from('-000043-03-15')],
    nested: { clock: Temporal.PlainTime.from('14:32:40') },
    n: 1,
    s: 'text',
  };
  assert.deepEqual(JSON.parse(writeJson(body)), {
    span: 'PT-2H',
    long: 'P-1DT-2H-30M',
    ahead: 'P1DT2H',
    caesar: '0044-03-15 BC',
    far: '10000-01-01',
    day: '2026-12-18',
    old: '0044-03-15T12:00:00 BC',
    at: '0044-03-15T12:00:00Z BC',
    now: '2026-12-18T14:32:40.038123Z',
    zoned: '2026-12-18T15:32:40+01:00',
    list: ['0044-03-15 BC'],
    nested: { clock: '14:32:40' },
    n: 1,
    s: 'text',
  });
  assert.equal(writeValue(Temporal.Duration.from('-PT2H')), 'PT-2H', 'a query string argument too');
  assert.equal(writeValue('x'), 'x');
});

test('a browser without Temporal: a date fails saying to load a polyfill; bigint and numeric need none', () => {
  const saved = globalThis.Temporal;
  delete (globalThis as { Temporal?: unknown }).Temporal;
  try {
    for (const shape of ['instant', 'dateTime', 'date', 'time', 'duration'] as const) {
      assert.throws(
        () => readJson(JSON.stringify({ at: '2026-12-18' }), { at: shape }),
        (error: Error) =>
          !(error instanceof ReferenceError) && /no Temporal/.test(error.message) && /polyfill/.test(error.message) &&
          /docs\/get-started\/client\.md/.test(error.message),
        shape,
      );
    }
    assert.deepEqual(readJson('{"n":42,"d":0.1}', { n: 'bigint', d: 'decimal' }), { n: 42, d: '0.1' });
    assert.equal(writeValue('x'), 'x');
  } finally {
    globalThis.Temporal = saved;
  }
});
