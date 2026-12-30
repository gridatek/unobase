// The database's values in JavaScript (docs/database/types.md): what the types of Supabase's generator say, and what the
// API's JSON has. Dates and times are their ISO text, bigint a number (an error past 2^53), numeric a number.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import { type Database, startDatabase } from '@unobase/testing';

import { loadConfig } from '../src/config.ts';
import { createDb, createDriverPool, createOwnConnection, type Db, type TransactionSql } from '../src/db.ts';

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

test("a query's values are those of the API's JSON: ISO text for dates and times, numbers for bigint and numeric", async () => {
  const values = [
    `timestamptz '2026-12-18 14:32:40.038123+00'`,
    `timestamptz '2026-12-18 14:32:40+05:30'`,
    `timestamptz '0044-03-15 12:00:00+00 BC'`,
    `timestamptz 'infinity'`,
    `timestamp '2026-12-18 14:32:40.038'`,
    `timestamp '0044-03-15 12:00:00 BC'`,
    `date '2026-12-18'`,
    `date '0044-03-15 BC'`,
    `date '10000-01-01'`,
    `time '14:32:40'`,
    `interval '1 day 2 hours'`,
    `CAST(9007199254740991 AS bigint)`,
    `CAST(19.90 AS numeric)`,
    `ARRAY[date '2026-12-18', NULL]`,
    `ARRAY[timestamptz '2026-12-18 14:32:40+00']`,
    `CAST(NULL AS timestamptz)`,
  ];
  for (const zone of ['UTC', 'Asia/Kolkata', 'America/New_York']) {
    await db.asSystem(async (sql) => {
      await sql`SELECT set_config('timezone', ${zone}, true)`;
      for (const value of values) {
        const [row] = await sql.unsafe(`SELECT ${value} AS value, to_json(${value})::text AS json`);
        assert.deepEqual(row!.value, JSON.parse(row!.json ?? 'null'), `${value} in ${zone}`);
      }
    });
  }
  const [row] = await db.sql`SELECT timestamptz '2026-12-18 14:32:40.038+00' AS at, CAST(19.90 AS numeric) AS price`;
  assert.deepEqual({ ...row }, { at: '2026-12-18T14:32:40.038+00:00', price: 19.9 });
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

test('dates as parameters: the text a query gave, as it is; a Date and a Temporal value too', async () => {
  const [sent] = await db.sql`
    SELECT CAST(${'2026-12-18T14:32:40.038123+00:00'} AS timestamptz) = timestamptz '2026-12-18 14:32:40.038123+00' AS at,
           CAST(${'0044-03-15 BC'} AS date) = date '0044-03-15 BC' AS ides,
           CAST(${'2026-12-18'} AS date) = date '2026-12-18' AS day,
           CAST(${'P1DT2H'} AS interval) = interval '1 day 2 hours' AS span,
           CAST(${new Date('2026-12-18T14:32:40Z')} AS timestamptz) = timestamptz '2026-12-18 14:32:40+00' AS date,
           CAST(${String(Temporal.Instant.from('2026-12-18T14:32:40Z'))} AS timestamptz) = timestamptz '2026-12-18 14:32:40+00' AS instant`;
  assert.deepEqual({ ...sent }, { at: true, ides: true, day: true, span: true, date: true, instant: true });
  // In a transaction as a user too (asUser), as a column's value.
  const [inside] = await db.asUser(null, (sql) => sql`SELECT ${'2026-12-18'} = date '2026-12-18' AS same`);
  assert.equal(inside!.same, true);
});

test("the database's own DateStyle changes nothing: the pool asks for ISO", async () => {
  const name = loadConfig(database.env()).db.name;
  await database.owner.unsafe(`ALTER DATABASE "${name}" SET datestyle = 'German, DMY'`);
  const german = createDb(loadConfig(database.env()).db);
  try {
    const [row] = await german.sql`SELECT date '2026-12-18' AS day, timestamptz '2026-12-18 14:32:40+00' AS at`;
    assert.deepEqual({ ...row }, { day: '2026-12-18', at: '2026-12-18T14:32:40+00:00' });
  } finally {
    await german.close();
    await database.owner.unsafe(`ALTER DATABASE "${name}" RESET datestyle`);
  }
});

test('sql.typed.date is a moment: its hour is kept', async () => {
  const { date } = db.sql.typed as unknown as { date: (value: Date) => string };
  const [row] = await db.sql`SELECT ${date(new Date('2026-12-30T09:00Z'))} AS at`;
  assert.equal(row!.at, '2026-12-30T09:00:00+00:00');
});

test("the database's own time zone changes nothing: every connection is in UTC", async () => {
  const config = loadConfig(database.env()).db;
  await database.owner.unsafe(`ALTER DATABASE "${config.name}" SET timezone = 'Pacific/Auckland'`);
  const values = createDb(config);
  const others = [createDriverPool(config), createOwnConnection(config, 'unobase-jobs')];
  try {
    // There, it was the 31st already.
    const [row] = await values.sql`
      SELECT at, to_jsonb(at) AS json, CAST(at AS date) AS day FROM (VALUES (timestamptz '2026-12-30 12:30+00')) AS moment(at)`;
    assert.deepEqual({ ...row }, { at: '2026-12-30T12:30:00+00:00', json: '2026-12-30T12:30:00+00:00', day: '2026-12-30' });
    for (const other of others) assert.equal((await other`SELECT current_setting('TimeZone') AS zone`)[0]!.zone, 'UTC');
  } finally {
    await Promise.all([values.close(), ...others.map((other) => other.end())]);
    await database.owner.unsafe(`ALTER DATABASE "${config.name}" RESET timezone`);
  }
});

test('a date and time as a parameter says its time zone: refused without, never guessed', async () => {
  for (const at of ['2026-12-30T09:00', '2026-12-30 09:00:00.5', '2026-12-30', 'now', '30/12/2026 09:00']) {
    await assert.rejects(db.sql`SELECT CAST(${at} AS timestamptz)`, /".+" is not a date and time with its time zone, such as 2026-12-30T09:00Z/, at);
    await assert.rejects(db.sql`SELECT CAST(${[at]} AS timestamptz[])`, /with its time zone/, at);
  }
  for (const at of ['2026-12-30T09:00Z', '2026-12-30T10:00+01:00', '2026-12-30 14:30:00.000+0530', '2026-12-30T09:00:00+00']) {
    const [row] = await db.sql`SELECT CAST(${at} AS timestamptz) AS at`;
    assert.equal(row!.at, '2026-12-30T09:00:00+00:00', at);
  }
  // What a query gave goes back as it was; the pool goes on.
  for (const at of ['infinity', '-infinity', '0044-03-15T12:00:00+00:00 BC', '1890-01-01T00:00:00+00:09:21']) {
    const [row] = await db.sql`SELECT CAST(${at} AS timestamptz) = CAST(CAST(${at} AS text) AS timestamptz) AS same`;
    assert.equal(row!.same, true, at);
  }
});

test('a timestamp parameter has no time zone, which PostgreSQL would drop: refused with one', async () => {
  for (const at of ['2026-12-30T08:00:00Z', '2026-12-30T09:00+01:00', '2026-12-30 09:00:00-03', '2026-12-30T09:00+01:00[Europe/Paris]', 'now']) {
    await assert.rejects(db.sql`SELECT CAST(${at} AS timestamp)`, /".+" is not a date and time without a time zone, such as 2026-12-30T09:00/, at);
  }
  for (const at of ['2026-12-30T09:00', '2026-12-30 09:00:00', String(Temporal.PlainDateTime.from('2026-12-30T09:00'))]) {
    const [row] = await db.sql`SELECT CAST(${at} AS timestamp) AS at`;
    assert.equal(row!.at, '2026-12-30T09:00:00', at);
  }
  for (const at of ['infinity', '0044-03-15T12:00:00 BC', '2026-12-30']) {
    const [row] = await db.sql`SELECT CAST(${at} AS timestamp) = CAST(CAST(${at} AS text) AS timestamp) AS same`;
    assert.equal(row!.same, true, at);
  }
});

test("Temporal's values go in and come back the same, each with its type (docs/database/dates.md)", async () => {
  const startsAt = Temporal.ZonedDateTime.from('2026-12-30T09:00:00.123456[Europe/Paris]');
  const [row] = await db.sql`
    SELECT CAST(${String(startsAt.toInstant())} AS timestamptz) AS moment, CAST(${String(startsAt.toPlainDateTime())} AS timestamp) AS date_time,
      CAST(${startsAt.timeZoneId} AS text) AS time_zone, CAST(${String(startsAt.toPlainDate())} AS date) AS day,
      CAST(${String(startsAt.toPlainTime())} AS time) AS hour, CAST(${'P1DT2H30M'} AS interval) AS duration`;
  assert.ok(Temporal.Instant.from(row!.moment).equals(startsAt.toInstant()));
  assert.ok(Temporal.PlainDateTime.from(row!.date_time).toZonedDateTime(row!.time_zone).equals(startsAt));
  assert.ok(Temporal.PlainDate.from(row!.day).equals(startsAt.toPlainDate()));
  assert.ok(Temporal.PlainTime.from(row!.hour).equals(startsAt.toPlainTime()));
  assert.equal(String(Temporal.Duration.from(row!.duration)), 'P1DT2H30M');
});

test("9:00 on the clock is the same moment for PostgreSQL and Temporal, when an hour comes twice or never too: the later one", async () => {
  const times = ['2026-12-30T09:00:00', '2026-10-25T02:30:00', '2026-03-29T02:30:00'];
  const moments = ['2026-12-30T08:00:00Z', '2026-10-25T01:30:00Z', '2026-03-29T01:30:00Z'];
  for (const [i, time] of times.entries()) {
    const [row] = await db.sql`SELECT CAST(${time} AS timestamp) AT TIME ZONE 'Europe/Paris' AS moment`;
    const read = Temporal.PlainDateTime.from(time).toZonedDateTime('Europe/Paris', { disambiguation: 'later' });
    assert.deepEqual([String(Temporal.Instant.from(row!.moment)), String(read.toInstant())], [moments[i], moments[i]], time);
  }
});

test("the CHECK of a time_zone column takes the names that Temporal reads too, and no other (docs/database/dates.md)", async () => {
  await database.owner.unsafe(`CREATE TABLE public.planned (
    date_time timestamp NOT NULL,
    time_zone text      NOT NULL,
    CHECK (isfinite(date_time) AND time_zone ~ '^(UTC|[A-Z][^0-9]*/[^0-9]+)$' AND date_time AT TIME ZONE time_zone IS NOT NULL)
  )`);
  const keep = (zone: string, time = '2026-07-01T09:00') => database.owner`INSERT INTO public.planned VALUES (${time}, ${zone})`;
  try {
    for (const zone of ['Europe/Paris', 'UTC', 'America/Port-au-Prince', 'America/Argentina/Buenos_Aires']) {
      await keep(zone);
      assert.ok(Temporal.Now.zonedDateTimeISO(zone), zone);
    }
    // AT TIME ZONE skips the zone lookup for an infinite timestamp.
    await assert.rejects(keep('Nowhere/Land', 'infinity'), /check constraint/);
    await assert.rejects(keep('UTC', '-infinity'), /check constraint/);
    // The last ones are rules of POSIX, which PostgreSQL reads, whatever name they have.
    for (const zone of ['+01:00', 'CET', 'Nowhere/Land', 'EST5EDT,M3.2.0/2,M11.1.0/2', 'Nowhere/Land+5', '<A/B>3', 'posix/Europe/Paris']) {
      await assert.rejects(keep(zone), /check constraint|not recognized/, zone);
    }
  } finally {
    await database.owner.unsafe('DROP TABLE public.planned');
  }
});

/** A table of names, and what adds to it as a caller, in a transaction of its own. */
async function steps(table: string) {
  await database.owner.unsafe(`CREATE TABLE public.${table} (name text); GRANT SELECT, INSERT ON public.${table} TO ub_caller, demo_app`);
  const user = randomUUID();
  const as = { user: <T>(work: (sql: TransactionSql) => Promise<T>) => db.asUser(user, work), system: <T>(work: (sql: TransactionSql) => Promise<T>) => db.asSystem(work) };
  const add = async (sql: TransactionSql, name: string) => void (await sql`INSERT INTO ${sql(`public.${table}`)} VALUES (${name})`);
  const names = async () => (await database.owner.unsafe(`SELECT name FROM public.${table} ORDER BY name`)).map((row) => row.name as string);
  return { user, as, add, names };
}

test('a transaction in another one, of the same caller, is part of it', async () => {
  for (const caller of ['user', 'system'] as const) {
    const { as, add, names } = await steps(`steps_${caller}`);
    const run = as[caller];
    // The outer one fails: the inner one's changes are undone too.
    await assert.rejects(
      run(async () => {
        await run((sql) => add(sql, 'undone'));
        throw new Error('outer failed');
      }),
      /outer failed/,
    );
    assert.deepEqual(await names(), []);
    // The inner one fails, and its caller goes on: only its own changes are undone, an SQL error's too.
    await run(async (sql) => {
      await add(sql, 'outer');
      await assert.rejects(
        run(async (inner) => {
          await add(inner, 'undone');
          throw new Error('inner failed');
        }),
        /inner failed/,
      );
      await assert.rejects(run((inner) => inner`SELECT 1 / 0`), { code: '22012' });
    });
    assert.deepEqual(await names(), ['outer']);
    // Started together, one of them failing in the middle of the others; and one in one in one.
    await run(async () => {
      const slowly = (name: string, fails = false) =>
        run(async (sql) => {
          await add(sql, name);
          await sql`SELECT pg_sleep(0.02)`;
          if (fails) throw new Error(`${name} failed`);
          await run((inner) => add(inner, `${name} inside`));
        });
      const results = await Promise.allSettled([slowly('a'), slowly('b', true), slowly('c')]);
      assert.deepEqual(results.map(({ status }) => status), ['fulfilled', 'rejected', 'fulfilled']);
    });
    assert.deepEqual(await names(), ['a', 'a inside', 'c', 'c inside', 'outer']);
  }
});

test('the outer transaction fails while others wait inside it: nothing of them stays, and none runs after it', async () => {
  const { as, add, names } = await steps('steps_failed');
  const inside: Promise<unknown>[] = [];
  await assert.rejects(
    as.user(async () => {
      const slow = as.user(async (sql) => {
        await add(sql, 'in progress');
        await sql`SELECT pg_sleep(0.05)`;
        await add(sql, 'in progress, later');
      });
      const waiting = as.user((sql) => add(sql, 'waiting'));
      // Not a transaction yet when the outer one fails: it was to be a part of it.
      const late = new Promise((resolve) => setTimeout(resolve, 150)).then(() => as.user((sql) => add(sql, 'late')));
      inside.push(slow, waiting, late);
      for (const promise of inside) promise.catch(() => {});
      throw new Error('outer failed');
    }),
    /outer failed/,
  );
  const [, waiting, late] = await Promise.allSettled(inside);
  for (const result of [waiting, late]) {
    assert.match(String((result as PromiseRejectedResult).reason), /the transaction it was in has failed/);
  }
  assert.deepEqual(await names(), []);
  // The connections are as before: nobody's role or transaction is left on one.
  const users = await Promise.all(Array.from({ length: 10 }, () => db.asSystem((sql) => sql`SELECT current_user AS name`)));
  assert.deepEqual([...new Set(users.map(([row]) => row!.name))], ['demo_app']);
});

test('a transaction in one of another caller is refused: it would wait for a second connection', async () => {
  const { user, as, add, names } = await steps('steps_mixed');
  const refused = (error: Error) => /inside a transaction .*before or after it/.test(error.message);
  await assert.rejects(as.user(async (sql) => { await add(sql, 'undone'); await as.system((inner) => add(inner, 'undone')); }), refused);
  await assert.rejects(as.system(() => as.user((sql) => add(sql, 'undone'))), refused);
  await assert.rejects(as.user(() => db.asUser(randomUUID(), (sql) => add(sql, 'undone'))), refused);
  await assert.rejects(as.user(() => db.asUser(user, (sql) => add(sql, 'undone'), { twoFactor: true })), refused);
  assert.deepEqual(await names(), []);
});

test('timeoutSeconds: the limit of each query, which the transaction may change for its own', async () => {
  const as = [
    (work: (sql: TransactionSql) => Promise<unknown>) => db.asUser(null, work, { timeoutSeconds: 1 }),
    (work: (sql: TransactionSql) => Promise<unknown>) => db.asSystem(work, { timeoutSeconds: 1 }),
  ];
  for (const limited of as) {
    await assert.rejects(limited((sql) => sql`SELECT pg_sleep(5)`), { code: '57014' });
    await limited(async (sql) => {
      await sql`SET LOCAL statement_timeout = '3s'`;
      await sql`SELECT pg_sleep(1.2)`;
    });
  }
});

test('signal: once it aborts, the query in progress stops, and one still waiting for a connection never starts', async () => {
  for (const as of [
    (work: (sql: TransactionSql) => Promise<unknown>, signal: AbortSignal) => db.asUser(null, work, { signal }),
    (work: (sql: TransactionSql) => Promise<unknown>, signal: AbortSignal) => db.asSystem(work, { signal }),
  ]) {
    const left = new AbortController();
    const began = Date.now();
    // More than the pool has connections.
    const all = Array.from({ length: 15 }, () => as((sql) => sql`SELECT pg_sleep(5)`, left.signal));
    setTimeout(() => left.abort(), 200);
    for (const { status, reason } of (await Promise.allSettled(all)) as PromiseRejectedResult[]) {
      assert.deepEqual([status, reason.status, reason.message], ['rejected', 499, 'The caller left before the answer']);
    }
    assert.ok(Date.now() - began < 3000, `${Date.now() - began} ms`);
  }
});

test('what a transaction started and that ends after it has its own', async () => {
  const { as, add, names } = await steps('steps_later');
  let later: Promise<void> | undefined;
  await as.user(async () => {
    later = new Promise((resolve) => setTimeout(resolve, 50)).then(() => as.system((sql) => add(sql, 'later')));
  });
  await later;
  assert.deepEqual(await names(), ['later']);
});

