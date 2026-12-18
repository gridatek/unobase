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

test('negative intervals, read and sent: PostgreSQL signs each part (P-1D), Temporal the whole (-P1D)', async () => {
  const [row] = await db.sql`
    SELECT interval '-1 day' AS day, interval '-2 hours' AS hours, interval '-1 day -2 hours -0.5 seconds' AS all_negative`;
  assert.equal(row!.day.toString(), '-P1D');
  assert.equal(row!.hours.toString(), '-PT2H');
  assert.equal(row!.all_negative.toString(), '-P1DT2H0.5S');
  const [sent] = await db.sql`
    SELECT CAST(${Temporal.Duration.from('-PT2H')} AS interval) = interval '-2 hours' AS hours,
           CAST(${Temporal.Duration.from('-P1DT2H')} AS interval) = interval '-1 day -2 hours' AS both`;
  assert.deepEqual({ ...sent }, { hours: true, both: true });
  // Mixed signs: no Temporal duration holds them; the error says so, and what to do.
  await assert.rejects(
    db.sql`SELECT interval '1 day -2 hours' AS span`,
    /interval P1DT-2H: its parts have different signs, which no Temporal\.Duration holds\. Cast it to text in SQL/,
  );
});

test('years before 1 and past 9999, read and sent; infinity is an error that says what to do', async () => {
  const [row] = await db.sql`
    SELECT date '0044-03-15 BC' AS ides, date '10000-01-01' AS far,
           timestamptz '0001-01-01 00:00:00+00 BC' AS year_zero, timestamp '12345-06-07 08:09:10' AS local`;
  // 44 BC is year -43 (1 BC is year 0), as ISO 8601 and Temporal count.
  assert.equal(row!.ides.toString(), '-000043-03-15');
  assert.equal(row!.far.toString(), '+010000-01-01');
  assert.equal(row!.year_zero.toString(), '0000-01-01T00:00:00Z');
  assert.equal(row!.local.toString(), '+012345-06-07T08:09:10');
  const [sent] = await db.sql`
    SELECT CAST(${row!.ides} AS date) = date '0044-03-15 BC' AS ides,
           CAST(${row!.far} AS date) = date '10000-01-01' AS far,
           CAST(${row!.year_zero} AS timestamptz) = timestamptz '0001-01-01 00:00:00+00 BC' AS year_zero,
           CAST(${row!.local} AS timestamp) = timestamp '12345-06-07 08:09:10' AS local`;
  assert.deepEqual({ ...sent }, { ides: true, far: true, year_zero: true, local: true });
  for (const type of ['timestamptz', 'timestamp', 'date']) {
    await assert.rejects(
      db.sql.unsafe(`SELECT CAST('infinity' AS ${type}) AS t`),
      /infinity: no Temporal value is infinite\. Use NULL, or cast it to text in SQL/,
    );
  }
  // The pool goes on.
  const [after] = await db.sql`SELECT date '2026-12-18' AS day`;
  assert.equal(after!.day.toString(), '2026-12-18');
});

test("the database's own DateStyle changes nothing: the pool asks for ISO", async () => {
  const name = loadConfig(database.env()).db.name;
  await database.owner.unsafe(`ALTER DATABASE "${name}" SET datestyle = 'German, DMY'`);
  const german = createDb(loadConfig(database.env()).db);
  try {
    const [row] = await german.sql`SELECT date '2026-12-18' AS day, timestamptz '2026-12-18 14:32:40+00' AS at`;
    assert.equal(row!.day.toString(), '2026-12-18');
    assert.equal(row!.at.toString(), '2026-12-18T14:32:40Z');
  } finally {
    await german.close();
    await database.owner.unsafe(`ALTER DATABASE "${name}" RESET datestyle`);
  }
});

test("a text Temporal can't read: the error gives Temporal's reason, not a range", async () => {
  // Past Temporal's range: said so. A text it can't read (a session that changed DateStyle): its reason.
  await assert.rejects(
    db.sql`SELECT CAST('5874897-12-31' AS date) AS far`,
    /5874897-12-31: past Temporal's range\. Cast it to text in SQL/,
  );
  await assert.rejects(
    db.asSystem(async (sql) => {
      await sql`SET LOCAL datestyle = 'SQL, DMY'`;
      return sql`SELECT date '2026-12-18' AS day`;
    }),
    (error: Error) => /18\/12\/2026: Temporal can't read it \(/.test(error.message) && !/range/.test(error.message),
  );
});
