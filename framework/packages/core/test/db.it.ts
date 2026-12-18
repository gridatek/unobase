// The database's values in JavaScript (docs/database/types.md): Temporal for dates and times, number for bigint (an
// error past 2^53, never a wrong number), string for numeric (exact). The same in the frontend (@unobase/client).
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { type Database, startDatabase } from '@unobase/testing';

import { loadConfig } from '../src/config.ts';
import { createDb, type Db } from '../src/db.ts';

let database: Database;
let db: Db;

before(async () => {
  database = await startDatabase();
  db = createDb(loadConfig(database.env()).db);
});

after(async () => {
  await db?.close();
  await database?.stop();
});

test('dates and times are Temporal values, bigint a number, numeric a string; arrays and nulls too', async () => {
  const [row] = await db.sql`
    SELECT timestamptz '2026-12-18 14:32:40.038+00' AS instant,
           timestamp '2026-12-18 14:32:40.038' AS local,
           date '2026-12-18' AS day,
           time '14:32:40' AS at,
           interval '1 day 2 hours' AS span,
           CAST(9007199254740991 AS bigint) AS big,
           CAST(19.99 AS numeric) AS price,
           ARRAY[date '2026-12-18', date '2026-12-19'] AS days,
           CAST(NULL AS timestamptz) AS none`;
  assert.ok(row!.instant instanceof Temporal.Instant);
  assert.equal(row!.instant.toString(), '2026-12-18T14:32:40.038Z');
  assert.ok(row!.local instanceof Temporal.PlainDateTime);
  assert.equal(row!.local.toString(), '2026-12-18T14:32:40.038');
  assert.ok(row!.day instanceof Temporal.PlainDate);
  assert.equal(row!.day.toString(), '2026-12-18');
  assert.ok(row!.at instanceof Temporal.PlainTime);
  assert.equal(row!.at.toString(), '14:32:40');
  assert.ok(row!.span instanceof Temporal.Duration);
  assert.equal(row!.span.toString(), 'P1DT2H');
  assert.equal(row!.big, 9007199254740991);
  assert.equal(row!.price, '19.99');
  assert.deepEqual(
    row!.days.map((day: Temporal.PlainDate) => day.toString()),
    ['2026-12-18', '2026-12-19'],
  );
  assert.equal(row!.none, null);
  // JSON: their ISO strings, as the database's own JSON gives them.
  assert.equal(JSON.stringify({ at: row!.instant }), '{"at":"2026-12-18T14:32:40.038Z"}');
});

test('a bigint past 2^53: an error, never a wrong number', async () => {
  await assert.rejects(
    db.sql`SELECT CAST(9007199254740993 AS bigint) AS big`,
    /9007199254740993 is past 2\^53: a number can't hold it exactly\. Cast it to text in SQL/,
  );
  // The pool goes on: the next query works.
  const [row] = await db.sql`SELECT CAST(42 AS bigint) AS n`;
  assert.equal(row!.n, 42);
});

test('Temporal values as parameters; a Date still is one', async () => {
  const [row] = await db.sql`
    SELECT CAST(${Temporal.Instant.from('2026-12-18T14:32:40Z')} AS timestamptz) = timestamptz '2026-12-18 14:32:40+00' AS instant,
           CAST(${Temporal.PlainDate.from('2026-12-18')} AS date) = date '2026-12-18' AS day,
           CAST(${Temporal.PlainDateTime.from('2026-12-18T14:32:40')} AS timestamp) = timestamp '2026-12-18 14:32:40' AS local,
           CAST(${Temporal.Duration.from('PT2H')} AS interval) = interval '2 hours' AS span,
           CAST(${new Date('2026-12-18T14:32:40Z')} AS timestamptz) = timestamptz '2026-12-18 14:32:40+00' AS date`;
  assert.deepEqual({ ...row }, { instant: true, day: true, local: true, span: true, date: true });
  // In a transaction as a user too (asUser), as a column's value.
  const [inside] = await db.asUser(null, (sql) => sql`SELECT ${Temporal.PlainDate.from('2026-12-18')} = date '2026-12-18' AS same`);
  assert.equal(inside!.same, true);
});
