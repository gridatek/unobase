/**
 * Startup check, the caller's role and the schemas (fn, ub, the project's), on a real PostgreSQL migrated by the real Flyway image.
 * Needs Docker. Run: nx run backend:integration-test.
 */
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';

import {
  APP_PASSWORD,
  APP_USER,
  type Database,
  DEMO_DB,
  ENVIRONMENT,
  FRAMEWORK_SQL,
  start,
  startDatabase,
} from '@unobase/testing';

import { dbFor } from '../../core/src/db.ts';
import { columnsWithoutTimeZone, DatabaseNotUpToDateError, functionsWithoutFile, stillPublicFunctions, tablesWithoutRowSecurity, uncalledFunctions, verifyDatabase, viewsPastPolicies } from '../../core/src/migrations/check.ts';
import { findScripts, locations } from '../../core/src/migrations/scripts.ts';

let db: Database;
const temp: string[] = [];

/** A copy of the framework's SQL, to change files without touching the real ones. */
function copyFrameworkSql(): string {
  const dir = mkdtempSync(join(tmpdir(), 'unobase-sql-'));
  temp.push(dir);
  cpSync(FRAMEWORK_SQL, dir, { recursive: true });
  return dir;
}

before(async () => {
  db = await startDatabase();
});

after(async () => {
  await db?.stop();
  for (const dir of temp) rmSync(dir, { recursive: true, force: true });
});

async function assertNotUpToDate(folder: string, pattern: RegExp, frameworkSql = FRAMEWORK_SQL): Promise<void> {
  await assert.rejects(verifyDatabase(db.app, folder, ENVIRONMENT, frameworkSql), (e: unknown) => {
    assert.ok(e instanceof DatabaseNotUpToDateError, String(e));
    assert.match(e.message, /not up to date/);
    assert.match(e.message, pattern);
    return true;
  });
}

describe('checksums', () => {
  test("Node's checksum equals the one Flyway stored, for every script in db/", async () => {
    const stored = await db.owner<{ script: string; checksum: number }[]>`
      SELECT DISTINCT ON (script) script, checksum
      FROM public.flyway_schema_history
      WHERE type = 'SQL' AND success
      ORDER BY script, installed_rank DESC`;
    const byScript = new Map(stored.map((row) => [row.script, row.checksum]));

    const scripts = findScripts(locations(DEMO_DB, ENVIRONMENT));
    assert.ok(scripts.length > 0);
    for (const script of scripts) {
      assert.equal(script.checksum, byScript.get(script.script), script.script);
    }
    assert.equal(scripts.length, byScript.size);
  });

  test("the same for the framework's SQL, in its own history table", async () => {
    const stored = await db.owner<{ script: string; checksum: number }[]>`
      SELECT DISTINCT ON (script) script, checksum
      FROM ub.flyway_schema_history
      WHERE type = 'SQL' AND success
      ORDER BY script, installed_rank DESC`;
    const byScript = new Map(stored.map((row) => [row.script, row.checksum]));

    const scripts = findScripts([join(FRAMEWORK_SQL, 'migrations'), join(FRAMEWORK_SQL, 'functions')]);
    assert.ok(scripts.length > 0);
    for (const script of scripts) {
      assert.equal(script.checksum, byScript.get(script.script), script.script);
    }
    assert.equal(scripts.length, byScript.size);
  });
});

describe('startup check', () => {
  test('an up-to-date database passes', async () => {
    assert.ok((await verifyDatabase(db.app, DEMO_DB, ENVIRONMENT)) > 0);
  });

  test('a pending migration is reported', async () => {
    const folder = db.copyDb();
    writeFileSync(join(folder, 'migrations', 'V999__pending_change.sql'), 'SELECT 1;\n');
    await assertNotUpToDate(folder, /V999__pending_change\.sql: pending migration/);
  });

  test('a pending migration below the latest applied one (out of order) is reported too', async () => {
    const folder = db.copyDb();
    writeFileSync(join(folder, 'migrations', 'V1_1__late.sql'), 'SELECT 1;\n');
    await assertNotUpToDate(folder, /V1_1__late\.sql: pending migration/);
  });

  test('a pending function is reported', async () => {
    const folder = db.copyDb();
    writeFileSync(join(folder, 'functions', 'R__2_999_new.sql'), 'SELECT 1;\n');
    await assertNotUpToDate(folder, /R__2_999_new\.sql: pending \(not applied yet\)/);
  });

  test('every problem is listed, each with its script', async () => {
    const folder = db.copyDb();
    writeFileSync(join(folder, 'migrations', 'V999__pending_change.sql'), 'SELECT 1;\n');
    appendFileSync(join(folder, 'functions', 'R__2_020_hello.sql'), '-- edited\n');
    await assert.rejects(verifyDatabase(db.app, folder, ENVIRONMENT), (e: unknown) => {
      assert.deepEqual((e as DatabaseNotUpToDateError).problems, [
        'V999__pending_change.sql: pending migration (not applied yet)',
        'R__2_020_hello.sql: changed since it was applied',
      ]);
      return true;
    });
  });

  test('a changed function is reported', async () => {
    const folder = db.copyDb();
    appendFileSync(join(folder, 'functions', 'R__2_020_hello.sql'), '-- edited\n');
    await assertNotUpToDate(folder, /R__2_020_hello\.sql: changed since it was applied/);
  });

  test('an edited applied migration is reported', async () => {
    const folder = db.copyDb();
    appendFileSync(join(folder, 'migrations', 'V1__create_projects.sql'), '-- edited\n');
    await assertNotUpToDate(
      folder,
      /V1__create_projects\.sql: changed after it was applied \(checksum -?\d+ in the database, -?\d+ locally\)\. .* add a new one instead/,
    );
  });

  test('a renamed applied migration is reported', async () => {
    const folder = db.copyDb();
    renameSync(join(folder, 'migrations', 'V1__create_projects.sql'), join(folder, 'migrations', 'V1__create_tasks.sql'));
    await assertNotUpToDate(folder, /V1__create_tasks\.sql: description changed after it was applied \(was 'create projects'\)/);
  });

  test('versions are numbers, as for Flyway: 1.0 is 1, and two files of one version are reported', async () => {
    const folder = db.copyDb();
    renameSync(join(folder, 'migrations', 'V1__create_projects.sql'), join(folder, 'migrations', 'V1_0__create_projects.sql'));
    assert.ok((await verifyDatabase(db.app, folder, ENVIRONMENT)) > 0);
    writeFileSync(join(folder, 'migrations', 'V1__other.sql'), 'SELECT 1;\n');
    await assertNotUpToDate(folder, /V1__other\.sql: more than one migration with version 1 \(also V1_0__create_projects\.sql\)/);
  });

  test("a pending migration of the framework's SQL (a newer server) is reported", async () => {
    const sql = copyFrameworkSql();
    writeFileSync(join(sql, 'migrations', 'V999__framework_change.sql'), 'SELECT 1;\n');
    await assertNotUpToDate(DEMO_DB, /framework SQL, V999__framework_change\.sql: pending migration/, sql);
  });

  test("an edited framework migration is reported, not mixed up with the project's V1", async () => {
    const sql = copyFrameworkSql();
    appendFileSync(join(sql, 'migrations', 'V1__create_auth.sql'), '-- edited\n');
    await assertNotUpToDate(DEMO_DB, /framework SQL, V1__create_auth\.sql: changed after it was applied/, sql);
  });

  test('a deleted function file is not a problem (Flyway ignores it too); a deleted migration is', async () => {
    const folder = db.copyDb();
    rmSync(join(folder, 'functions', 'R__2_020_hello.sql'));
    assert.ok((await verifyDatabase(db.app, folder, ENVIRONMENT)) > 0);
    rmSync(join(folder, 'migrations', 'V2__describe_projects.sql'));
    await assertNotUpToDate(folder, /V2__describe_projects\.sql: applied to the database but not found locally/);
  });

  test('functions no file creates anymore: none in the demo; a deleted function file leaves one', async () => {
    assert.deepEqual(await functionsWithoutFile(db.app, DEMO_DB, ENVIRONMENT), []);
    const folder = db.copyDb();
    rmSync(join(folder, 'functions', 'R__2_020_hello.sql'));
    assert.deepEqual(await functionsWithoutFile(db.app, folder, ENVIRONMENT), ['fn.hello']);
  });

  test('functions still open to visitors though no file says @public anymore: none in the demo; its comment deleted leaves one', async () => {
    assert.deepEqual(await stillPublicFunctions(db.app, DEMO_DB, ENVIRONMENT), []);
    const folder = db.copyDb();
    const file = join(folder, 'functions', 'R__2_020_hello.sql');
    const hello = readFileSync(file, 'utf8');
    const withoutComment = hello.replace(/COMMENT ON FUNCTION fn\.hello.*;/, '');
    assert.notEqual(withoutComment, hello);
    writeFileSync(file, withoutComment);
    assert.deepEqual(await stillPublicFunctions(db.app, folder, ENVIRONMENT), ['fn.hello']);
    // The comment without the hint, but not migrated yet: visitors can still call it.
    writeFileSync(file, hello.replace('\\n@public', ''));
    assert.deepEqual(await stillPublicFunctions(db.app, folder, ENVIRONMENT), ['fn.hello']);
    // No file at all: functionsWithoutFile reports it.
    rmSync(file);
    assert.deepEqual(await stillPublicFunctions(db.app, folder, ENVIRONMENT), []);
  });

  test('a line ending change is not a change (like Flyway)', async () => {
    const folder = db.copyDb();
    const file = join(folder, 'functions', 'R__2_020_hello.sql');
    writeFileSync(file, readFileSync(file, 'utf8').replace(/\r?\n/g, '\r\n'));
    assert.ok((await verifyDatabase(db.app, folder, ENVIRONMENT)) > 0);
  });

  test('a database that was never migrated is reported', async () => {
    await db.owner.unsafe('CREATE DATABASE never_migrated');
    const empty = db.pool(APP_USER, APP_PASSWORD, 1, 'never_migrated');
    try {
      await assert.rejects(verifyDatabase(empty, DEMO_DB, ENVIRONMENT), /ub\.flyway_schema_history does not exist/);
    } finally {
      await empty.end();
    }
  });
});

describe("the caller's role", () => {
  test('ub_caller, with the user id when logged in, or the app account; nothing leaks between transactions', async () => {
    const roles = dbFor(db.pool(APP_USER, APP_PASSWORD, 1));
    try {
      const userId = '7b0c1a52-3f1e-4c55-9a59-2f7f4b0f6a01';
      const visitor = await roles.asUser(null, async (tx) => (await tx`SELECT current_user AS role, ub.user_id() AS id`)[0]!);
      assert.deepEqual({ ...visitor }, { role: 'ub_caller', id: null });

      const asUser = await roles.asUser(
        userId,
        async (tx) => (await tx`SELECT current_user AS role, current_setting('app.user_id', true) AS id`)[0]!,
      );
      assert.deepEqual({ ...asUser }, { role: 'ub_caller', id: userId });

      // Same (single) connection afterwards: back to the app account, no user id.
      const asSystem = await roles.asSystem(
        async (tx) =>
          (await tx`SELECT current_user AS role, coalesce(current_setting('app.user_id', true), '') AS id`)[0]!,
      );
      assert.deepEqual({ ...asSystem }, { role: APP_USER, id: '' });
    } finally {
      await roles.close();
    }
  });

  test("the only ones Unobase creates: with the app account, and an AI assistant's, which has no login; a function run for a request reads none of the passwords of ub", async () => {
    const created = await db.owner`SELECT rolname AS name, rolcanlogin AS login FROM pg_roles WHERE rolname !~ '^pg_' AND rolname <> current_user ORDER BY 1`;
    assert.deepEqual(created.map((row) => ({ ...row })), [
      { name: APP_USER, login: true },
      { name: 'ub_caller', login: false },
      { name: 'ub_reader', login: false },
    ]);
    await db.owner.unsafe('CREATE FUNCTION fn.leak() RETURNS SETOF text LANGUAGE sql AS $$ SELECT password FROM ub.accounts $$');
    const roles = dbFor(db.app);
    try {
      for (const userId of [null, '7b0c1a52-3f1e-4c55-9a59-2f7f4b0f6a01']) {
        await assert.rejects(roles.asUser(userId, (tx) => tx`SELECT * FROM fn.leak()`), { code: '42501', message: 'permission denied for table accounts' });
      }
    } finally {
      await db.owner`DROP FUNCTION fn.leak()`;
    }
  });
});

describe('server', () => {
  test('starts on an up-to-date database and reports healthy', async () => {
    const server = await start({ env: db.env() });
    try {
      const response = await fetch(`http://localhost:${server.port}/api/health`);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { status: 'UP' });
    } finally {
      await server.close();
    }
  });

  test('refuses to start when the database is not up to date', async () => {
    const folder = db.copyDb();
    writeFileSync(join(folder, 'migrations', 'V999__pending_change.sql'), 'SELECT 1;\n');
    await assert.rejects(
      start({ env: { ...db.env(), 'db.location': folder } }),
      /V999__pending_change\.sql/,
    );
  });
});

describe('the schemas (docs/database/database-structure.md)', () => {
  /** A new database, and the settings of a Flyway run on it. */
  async function otherDatabase(name: string) {
    await db.owner.unsafe(`CREATE DATABASE ${name}`);
    const owner = db.pool(db.container.getUsername(), db.container.getPassword(), 1, name);
    return { owner, settings: { FLYWAY_URL: `jdbc:postgresql://postgres:5432/${name}` } };
  }

  test("the project's tables where it wants: public, also without a prefix, or its own schema; never in ub", async () => {
    const { owner, settings } = await otherDatabase('own_schemas');
    try {
      // What the database already had: not a reason to refuse it.
      await owner`CREATE TABLE public.before_unobase (id int)`;
      // A database can open everything new to requests, or to everyone: the framework's tables and the histories must be closed again.
      for (const kind of ['TABLES', 'SEQUENCES']) {
        await owner.unsafe(`ALTER DEFAULT PRIVILEGES GRANT ALL ON ${kind} TO PUBLIC, ub_caller, ${APP_USER}`);
      }
      const folder = db.copyDb();
      writeFileSync(
        join(folder, 'migrations', 'V999__notes.sql'),
        'CREATE TABLE notes (id int);\nCREATE SCHEMA billing;\nCREATE TABLE billing.invoices (id int);\n',
      );
      await db.migrate(folder, settings);
      const where = await owner`
        SELECT schemaname || '.' || tablename AS name FROM pg_tables
        WHERE tablename IN ('notes', 'invoices', 'before_unobase', 'users', 'flyway_schema_history') ORDER BY 1`;
      assert.deepEqual(where.map((row) => row.name), [
        'billing.invoices',
        'public.before_unobase',
        'public.flyway_schema_history',
        'public.notes',
        'ub.flyway_schema_history',
        'ub.users',
      ]);
      const schemas = await owner`
        SELECT nspname AS name FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema' ORDER BY 1`;
      assert.deepEqual(schemas.map((row) => row.name), ['billing', 'fn', 'public', 'ub']);
      assert.ok((await verifyDatabase(owner, folder, ENVIRONMENT)) > 0);

      // A request reaches the project's tables, not the framework's, nor the two histories.
      const allowed = async (table: string) => {
        const [row] = await owner`
          SELECT has_table_privilege('ub_caller', ${table}, 'SELECT') AS allowed`;
        return row!['allowed'];
      };
      for (const table of ['public.notes', 'billing.invoices']) assert.equal(await allowed(table), true, table);
      for (const table of ['ub.users', 'ub.jobs', 'ub.files', 'ub.events', 'ub.flyway_schema_history', 'public.flyway_schema_history']) {
        assert.equal(await allowed(table), false, table);
      }
      const open = await owner`
        SELECT DISTINCT c.relname AS name FROM pg_class c, aclexplode(c.relacl) AS acl -- grantee 0: PUBLIC
        WHERE c.relnamespace = 'ub'::regnamespace AND acl.grantee IN (0, 'ub_caller'::regrole) ORDER BY 1`;
      assert.deepEqual(open.map((row) => row.name), [], 'tables and sequences of ub open to requests');
      // An AI assistant (unobase mcp) reads the project's tables, and of the framework's those without a secret; it writes nowhere.
      const read = await owner`
        SELECT n.nspname || '.' || c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind = 'r' AND n.nspname IN ('ub', 'billing', 'public') AND has_any_column_privilege('ub_reader', c.oid, 'SELECT')
          AND (n.nspname = 'ub' OR c.relname IN ('notes', 'invoices', 'flyway_schema_history')) ORDER BY 1`;
      assert.deepEqual(read.map((row) => row.name), [
        'billing.invoices', 'public.notes', 'ub.audit_log', 'ub.events', 'ub.files', 'ub.jobs', 'ub.presence', 'ub.schedules', 'ub.users',
      ]);
      const written = await owner`
        SELECT c.relname AS name FROM pg_class c, aclexplode(c.relacl) AS acl WHERE acl.grantee = 'ub_reader'::regrole AND acl.privilege_type <> 'SELECT'`;
      assert.deepEqual(written.map((row) => row.name), []);
      // The backend reads the two histories (its startup check), and changes neither.
      for (const table of ['ub.flyway_schema_history', 'public.flyway_schema_history']) {
        const [row] = await owner`
          SELECT has_table_privilege(${APP_USER}, ${table}, 'SELECT') AS read, has_table_privilege(${APP_USER}, ${table}, 'INSERT, UPDATE, DELETE') AS write`;
        assert.deepEqual({ ...row }, { read: true, write: false }, table);
      }
    } finally {
      await owner.end();
    }
  });

  test("${…} in the project's SQL is its text: nothing takes its place, and the startup check agrees with Flyway", async () => {
    const { owner, settings } = await otherDatabase('dollar_text');
    try {
      const folder = db.copyDb();
      const text = 'Hello ${name}, ${app_user} ${app_password} ${flyway:timestamp}';
      writeFileSync(join(folder, 'migrations', 'V999__texts.sql'), `CREATE TABLE texts (text text);\nINSERT INTO texts VALUES ('${text}');\n`);
      writeFileSync(join(folder, 'functions', 'R__2_999_text.sql'), `CREATE FUNCTION fn.text() RETURNS text LANGUAGE sql AS $$ SELECT '${text}' $$;\n`);
      await db.migrate(folder, settings);
      const [row] = await owner`SELECT text AS migration, fn.text() AS function FROM texts`;
      assert.deepEqual({ ...row }, { migration: text, function: text });
      assert.ok((await verifyDatabase(owner, folder, ENVIRONMENT)) > 0);
    } finally {
      await owner.end();
    }
  });

  test("another app's Flyway history in its own schema stays untouched, whether the project has migrations or only functions", async () => {
    const { owner, settings } = await otherDatabase('spring_app');
    try {
      const folder = db.copyDb();
      const functionsOnly = mkdtempSync(join(tmpdir(), 'unobase-db-'));
      temp.push(functionsOnly);
      cpSync(folder, functionsOnly, { recursive: true });
      for (const part of ['migrations', 'functions', 'seeds']) rmSync(join(functionsOnly, part), { recursive: true, force: true });
      for (const part of ['migrations', 'functions', 'seeds/shared', `seeds/${ENVIRONMENT}`]) mkdirSync(join(functionsOnly, part), { recursive: true });
      writeFileSync(join(functionsOnly, 'functions', 'R__2_010_one.sql'), 'CREATE OR REPLACE FUNCTION fn.one() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\n');
      await owner.unsafe(`
        CREATE SCHEMA other_app;
        CREATE TABLE other_app.flyway_schema_history (installed_rank int PRIMARY KEY, version varchar(50), description varchar(200) NOT NULL,
          type varchar(20) NOT NULL, script varchar(1000) NOT NULL, checksum int, installed_by varchar(100) NOT NULL,
          installed_on timestamp NOT NULL DEFAULT now(), execution_time int NOT NULL, success boolean NOT NULL);
        INSERT INTO other_app.flyway_schema_history VALUES (1, '1', 'spring', 'SQL', 'V1__spring.sql', 42, 'spring', '2026-01-01', 1, true);
        CREATE FUNCTION public.spring_total() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$`);
      const theirs = async () => JSON.stringify(await owner`SELECT * FROM other_app.flyway_schema_history ORDER BY installed_rank`);
      const before = await theirs();
      for (const project of [functionsOnly, folder]) {
        await db.migrate(project, settings);
        assert.equal(await theirs(), before);
        for (const role of ['ub_caller', APP_USER]) {
          const [row] = await owner`SELECT has_table_privilege(${role}, 'other_app.flyway_schema_history', 'SELECT, INSERT, UPDATE, DELETE') AS any`;
          assert.equal(row!.any, false, role);
        }
        // Its functions are its own: no advice to drop them (fn.one is the first project's).
        assert.deepEqual(await functionsWithoutFile(owner, project, ENVIRONMENT), project === folder ? ['fn.one'] : []);
        assert.ok((await verifyDatabase(owner, project, ENVIRONMENT)) > 0);
      }
    } finally {
      await owner.end();
    }
  });

  test("the tables of another app, with an account of its own: migrate succeeds, and gives no rights on them", async () => {
    await db.owner.unsafe(`
      CREATE ROLE other_app NOLOGIN;
      CREATE ROLE migrator LOGIN CREATEROLE PASSWORD 'migrator_test';
      GRANT ub_caller, ${APP_USER} TO migrator WITH ADMIN OPTION, INHERIT FALSE`);
    const project = db.copyDb();
    writeFileSync(
      join(project, 'migrations', 'V999__notes.sql'),
      'CREATE TABLE notes (id serial);\nCREATE SCHEMA billing;\nCREATE TABLE billing.invoices (id serial);\n',
    );
    // A hosted database's migration account, refused what it doesn't own; and a superuser, as locally, refused nothing.
    for (const [name, account] of [
      ['shared_hosted', { FLYWAY_USER: 'migrator', FLYWAY_PASSWORD: 'migrator_test' }],
      ['shared_local', {}],
    ] as const) {
      const { owner, settings } = await otherDatabase(name);
      try {
        await owner.unsafe(`
          ALTER DATABASE ${name} OWNER TO ${name === 'shared_hosted' ? 'migrator' : db.container.getUsername()};
          CREATE TABLE public.orders (id serial);
          ALTER TABLE public.orders OWNER TO other_app;
          CREATE SCHEMA other AUTHORIZATION other_app;
          CREATE TABLE other.customers (id serial);
          ALTER TABLE other.customers OWNER TO other_app;
          CREATE TABLE other.flyway_schema_history (id int);
          ALTER TABLE other.flyway_schema_history OWNER TO other_app`);
        await db.migrate(project, { ...settings, ...account });
        for (const role of ['ub_caller', APP_USER]) {
          const rights = async (table: string) => {
            const [row] = await owner`
              SELECT has_table_privilege(${role}, ${table}, 'SELECT, INSERT, UPDATE, DELETE') AS "table",
                     has_sequence_privilege(${role}, pg_get_serial_sequence(${table}, 'id'), 'USAGE, SELECT') AS sequence`;
            return { ...row };
          };
          for (const table of ['public.notes', 'billing.invoices']) {
            assert.deepEqual(await rights(table), { table: true, sequence: true }, `${name}: ${role} on ${table}`);
          }
          for (const table of ['public.orders', 'other.customers']) {
            assert.deepEqual(await rights(table), { table: false, sequence: false }, `${name}: ${role} on ${table}`);
          }
          const [other] = await owner`
            SELECT has_schema_privilege(${role}, 'other', 'USAGE') AS schema, has_schema_privilege(${role}, 'billing', 'USAGE') AS billing,
                   has_table_privilege(${role}, 'other.flyway_schema_history', 'SELECT, INSERT, UPDATE, DELETE') AS history`;
          assert.deepEqual({ ...other }, { schema: false, billing: true, history: false }, `${name}: ${role}`);
        }
        for (const [table, allowed] of [['public.notes', true], ['billing.invoices', true], ['public.orders', false], ['other.customers', false]] as const) {
          const [reader] = await owner`SELECT has_table_privilege('ub_reader', ${table}, 'SELECT') AS allowed`;
          assert.equal(reader!.allowed, allowed, `${name}: ub_reader on ${table}`);
        }
      } finally {
        await owner.end();
      }
    }
  });

  test("another app's Flyway history in public: refused, untouched, whether the project has migrations or only functions", async () => {
    const { owner, settings } = await otherDatabase('flyway_in_public');
    try {
      const withMigrations = db.copyDb();
      const functionsOnly = db.copyDb();
      for (const part of ['migrations', 'functions', 'seeds']) rmSync(join(functionsOnly, part), { recursive: true, force: true });
      for (const part of ['migrations', 'functions', 'seeds/shared', `seeds/${ENVIRONMENT}`]) mkdirSync(join(functionsOnly, part), { recursive: true });
      writeFileSync(join(functionsOnly, 'functions', 'R__2_010_one.sql'), 'CREATE OR REPLACE FUNCTION fn.one() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\n');
      await owner.unsafe(`
        CREATE TABLE public.flyway_schema_history (installed_rank int PRIMARY KEY, version varchar(50), description varchar(200) NOT NULL,
          type varchar(20) NOT NULL, script varchar(1000) NOT NULL, checksum int, installed_by varchar(100) NOT NULL,
          installed_on timestamp NOT NULL DEFAULT now(), execution_time int NOT NULL, success boolean NOT NULL);
        INSERT INTO public.flyway_schema_history VALUES (1, '1', 'spring', 'SQL', 'V1__spring.sql', 42, 'spring', '2026-01-01', 1, true)`);
      const theirs = async () => JSON.stringify(await owner`SELECT * FROM public.flyway_schema_history ORDER BY installed_rank`);
      const before = await theirs();
      for (const project of [functionsOnly, withMigrations]) {
        await assert.rejects(db.migrate(project, settings), /another app's Flyway history is in public/);
        assert.equal(await theirs(), before);
        const [row] = await owner`SELECT to_regclass('ub.users') AS made`;
        assert.equal(row!.made, null);
      }
    } finally {
      await owner.end();
    }
  });

  test('the tables requests reach without row-level security are reported: no other', async () => {
    assert.deepEqual(await tablesWithoutRowSecurity(db.app), []);
    await db.owner.unsafe(`
      CREATE SCHEMA billing;
      CREATE TABLE public.open (id int);
      CREATE TABLE billing."Invoices" (id int, year int) PARTITION BY LIST (year);
      CREATE TABLE billing.invoices_2026 PARTITION OF billing."Invoices" FOR VALUES IN (2026);
      CREATE TABLE public.locked (id int);
      ALTER TABLE public.locked ENABLE ROW LEVEL SECURITY;
      -- Requests can read a partition itself, where its parent's policies don't apply.
      CREATE TABLE billing.payments (id int, year int) PARTITION BY LIST (year);
      ALTER TABLE billing.payments ENABLE ROW LEVEL SECURITY;
      CREATE TABLE billing.payments_2025 PARTITION OF billing.payments FOR VALUES IN (2025);
      ALTER TABLE billing.payments_2025 ENABLE ROW LEVEL SECURITY;
      CREATE TABLE billing.payments_2026 PARTITION OF billing.payments FOR VALUES IN (2026);
      CREATE SCHEMA closed;
      CREATE TABLE closed.unreachable (id int);
      CREATE TABLE public.of_another_app (id int);
      CREATE TABLE public.of_an_extension (id int);
      ALTER EXTENSION plpgsql ADD TABLE public.of_an_extension;
      CREATE VIEW public.open_ids AS SELECT id FROM public.open;
      GRANT USAGE ON SCHEMA billing TO ub_caller;
      GRANT SELECT ON ALL TABLES IN SCHEMA billing, closed TO ub_caller;
      GRANT SELECT ON public.open_ids, public.locked, public.of_an_extension TO ub_caller;
      GRANT INSERT ON public.open TO ub_caller`);
    try {
      assert.deepEqual(await tablesWithoutRowSecurity(db.app), ['billing."Invoices"', 'billing.invoices_2026', 'billing.payments_2026', 'public.open']);
    } finally {
      await db.owner.unsafe(`
        ALTER EXTENSION plpgsql DROP TABLE public.of_an_extension;
        DROP SCHEMA billing, closed CASCADE;
        DROP TABLE public.open, public.locked, public.of_another_app, public.of_an_extension CASCADE`);
    }
  });

  test("the views that read past their tables' policies are reported, as requests read them: no other", async () => {
    assert.deepEqual(await viewsPastPolicies(db.app), []);
    // No policy lets anybody read these rows: whoever sees one reads past the policies.
    const locked = (table: string) => `
      CREATE TABLE ${table} (id int);
      INSERT INTO ${table} VALUES (1);
      ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`;
    await db.owner.unsafe(`
      CREATE SCHEMA report;
      CREATE ROLE sales_owner NOLOGIN;
      ${['public.sales', 'public."Refunds"', 'public.forced', 'public.theirs'].map(locked).join('')}
      CREATE TABLE public.open (id int);
      INSERT INTO public.open VALUES (1);

      CREATE VIEW report."Totals" AS SELECT id FROM public.sales JOIN public."Refunds" USING (id);
      CREATE VIEW public.in_a_condition AS SELECT id FROM public.open WHERE id IN (SELECT id FROM public.sales);
      CREATE VIEW public.safe WITH (security_invoker = true) AS SELECT id FROM public.sales;
      CREATE VIEW public.over_safe AS SELECT id FROM public.safe;
      CREATE VIEW public.over_totals AS SELECT id FROM report."Totals";
      CREATE VIEW public.their_own AS SELECT id FROM public.theirs;

      CREATE VIEW public.safe_too WITH (security_invoker = on) AS SELECT id FROM public.safe;
      CREATE VIEW public.meant WITH (security_invoker = false) AS SELECT id FROM public.sales;
      CREATE VIEW public.over_meant AS SELECT id FROM public.meant;
      CREATE VIEW public.of_open AS SELECT id FROM public.open;
      CREATE VIEW public.of_forced AS SELECT id FROM public.forced;
      CREATE VIEW public.of_others AS SELECT id FROM public.sales;
      CREATE VIEW public.unreached AS SELECT id FROM public.sales;
      CREATE VIEW public.of_an_extension AS SELECT id FROM public.sales;
      ALTER EXTENSION plpgsql ADD VIEW public.of_an_extension;

      -- The policies stop an account that doesn't own the table, and its owner too with FORCE.
      ALTER TABLE public.forced FORCE ROW LEVEL SECURITY;
      ALTER TABLE public.forced OWNER TO sales_owner;
      ALTER TABLE public.theirs OWNER TO sales_owner;
      ALTER VIEW public.of_forced OWNER TO sales_owner;
      ALTER VIEW public.their_own OWNER TO sales_owner;
      ALTER VIEW public.of_others OWNER TO sales_owner;
      GRANT SELECT ON public.sales TO sales_owner;
      GRANT USAGE ON SCHEMA report TO ub_caller;
      GRANT SELECT ON report."Totals", public.in_a_condition, public.safe, public.over_safe, public.over_totals, public.their_own, public.safe_too,
        public.meant, public.over_meant, public.of_open, public.of_forced, public.of_others, public.of_an_extension,
        public.sales, public."Refunds", public.open TO ub_caller`);
    try {
      const past = {
        'public.in_a_condition': 'public.sales',
        'public.their_own': 'public.theirs',
        'report."Totals"': 'public."Refunds", public.sales',
      };
      assert.deepEqual(await viewsPastPolicies(db.app), Object.entries(past).map(([view, tables]) => `${view} (${tables})`));
      const rows = (view: string) => db.owner.begin(async (sql) => {
        await sql`SET LOCAL ROLE ub_caller`;
        return (await sql.unsafe(`SELECT id FROM ${view}`)).length;
      });
      for (const view of Object.keys(past)) assert.equal(await rows(view), 1, view);
      for (const view of ['public.safe', 'public.over_safe', 'public.safe_too', 'public.of_forced', 'public.of_others']) assert.equal(await rows(view), 0, view);
      // Through report."Totals", the one to change.
      assert.equal(await rows('public.over_totals'), 1);
      await db.owner.unsafe('ALTER VIEW report."Totals" SET (security_invoker = true)');
      assert.equal(await rows('public.over_totals'), 0);
    } finally {
      await db.owner.unsafe(`
        ALTER EXTENSION plpgsql DROP VIEW public.of_an_extension;
        DROP SCHEMA report CASCADE;
        DROP TABLE public.sales, public."Refunds", public.forced, public.theirs, public.open CASCADE;
        DROP ROLE sales_owner`);
    }
  });

  test('the timestamp columns requests reach are reported, but next to a time_zone: they forget the time zone', async () => {
    assert.deepEqual(await columnsWithoutTimeZone(db.app), []);
    await db.owner.unsafe(`
      CREATE DOMAIN public.local_time AS timestamp;
      CREATE DOMAIN public.stops AS public.local_time[];
      CREATE TABLE public."Trips" (
        id int, leaves timestamp, "backAt" timestamp(0)[], booked timestamptz, day date, gone timestamp,
        wakes public.local_time, naps public.local_time[], stops public.stops, legs public.stops[], note text, tags text[]
      ) PARTITION BY LIST (id);
      ALTER TABLE public."Trips" DROP COLUMN gone;
      CREATE TABLE public.trips_1 PARTITION OF public."Trips" FOR VALUES IN (1);
      CREATE TABLE public.of_another_app (at timestamp);
      CREATE TABLE public.planned (date_time timestamp, time_zone text);
      CREATE VIEW public.leaving AS SELECT leaves FROM public."Trips";
      GRANT SELECT ON public."Trips", public.trips_1, public.planned, public.leaving TO ub_caller`);
    try {
      const columns = ['leaves', '"backAt"', 'wakes', 'naps', 'stops', 'legs'];
      assert.deepEqual(await columnsWithoutTimeZone(db.app), columns.map((column) => `public."Trips".${column}`));
    } finally {
      await db.owner.unsafe('DROP TABLE public."Trips", public.planned, public.of_another_app CASCADE; DROP DOMAIN public.stops, public.local_time');
    }
  });

  test('a hook outside ub, or a function meant for the API outside fn, is reported: nothing would call it', async () => {
    assert.deepEqual(await uncalledFunctions(db.app), []);
    await db.owner.unsafe(`
      CREATE SCHEMA lost;
      CREATE FUNCTION fn.auth_email(kind text, link text, details jsonb) RETURNS text LANGUAGE sql AS $$ SELECT kind $$;
      CREATE FUNCTION lost.job_report(payload jsonb) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;
      CREATE FUNCTION fn.job_search(filter jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT filter $$;
      CREATE FUNCTION lost.job_title(id int) RETURNS text LANGUAGE sql AS $$ SELECT 'a helper' $$;
      CREATE FUNCTION public.meant_for_all() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;
      COMMENT ON FUNCTION public.meant_for_all() IS E'For visitors.\\n@public';
      CREATE FUNCTION public.not_meant() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;
      COMMENT ON FUNCTION public.not_meant() IS 'Not @public.'`);
    try {
      const hook = (from: string, name: string) => `${from}.${name}: the framework calls this hook only in ub: create it as ub.${name} (https://github.com/gridatek/unobase/blob/main/docs/database/database-structure.md#the-rule)`;
      assert.deepEqual(await uncalledFunctions(db.app), [
        hook('fn', 'auth_email'),
        hook('lost', 'job_report'),
        'public.meant_for_all: its comment has @public, but it is not exposed: only functions of fn are at /api/rpc, create it as fn.meant_for_all (https://github.com/gridatek/unobase/blob/main/docs/database/database-structure.md#the-rule)',
      ]);
    } finally {
      await db.owner.unsafe(`DROP SCHEMA lost CASCADE; DROP FUNCTION fn.auth_email(text, text, jsonb), fn.job_search(jsonb), public.meant_for_all(), public.not_meant()`);
    }
  });

  test('a hook with other arguments than the framework calls it with is reported, with the right ones', async () => {
    await db.owner.unsafe(`
      CREATE FUNCTION ub.auth_email(kind text, link text) RETURNS text LANGUAGE sql AS $$ SELECT kind $$;
      CREATE FUNCTION ub.may_sign_up(email text, name text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      CREATE FUNCTION ub.job_report() RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;
      CREATE FUNCTION ub.job_export(payload json) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$`);
    try {
      const hook = (written: string, right: string) => `${written}: the framework calls this hook with other arguments: create it as ${right} (https://github.com/gridatek/unobase/blob/main/docs/database/database-structure.md#the-rule)`;
      assert.deepEqual(await uncalledFunctions(db.app), [
        hook('ub.auth_email(text, text)', 'ub.auth_email(kind text, link text, details jsonb)'),
        hook('ub.job_export(json)', 'ub.job_export(payload jsonb)'),
        hook('ub.job_report()', 'ub.job_report(payload jsonb)'),
        hook('ub.may_sign_up(text, text)', 'ub.may_sign_up(email text)'),
      ]);
      await db.owner.unsafe('DROP FUNCTION ub.may_sign_up(text, text)');
      // The right one beside them: the framework calls it, whatever other functions have its name.
      await db.owner.unsafe(`
        CREATE FUNCTION ub.auth_email(kind text, link text, details jsonb) RETURNS TABLE (subject text, body text, html text) LANGUAGE sql AS $$ SELECT kind, link, link WHERE false $$;
        CREATE FUNCTION ub.job_report(payload jsonb) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;
        CREATE FUNCTION ub.job_export(payload jsonb) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$`);
      assert.deepEqual(await uncalledFunctions(db.app), []);
    } finally {
      await db.owner.unsafe(`
        DROP FUNCTION IF EXISTS ub.auth_email(text, text), ub.auth_email(text, text, jsonb),
          ub.job_report(), ub.job_report(jsonb), ub.job_export(json), ub.job_export(jsonb)`);
    }
  });

  test('a hook whose file is gone is reported too: the framework would still call it', async () => {
    await db.owner`CREATE FUNCTION ub.job_forgotten(payload jsonb) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$`;
    try {
      assert.deepEqual(await functionsWithoutFile(db.app, DEMO_DB, ENVIRONMENT), ['ub.job_forgotten']);
    } finally {
      await db.owner`DROP FUNCTION ub.job_forgotten(jsonb)`;
    }
  });

  test('a table in fn, which holds only the API\'s functions, makes the migration fail and the app refuse to start', async () => {
    const table = `oops_${crypto.randomUUID().replaceAll('-', '')}`;
    await db.owner.unsafe(`CREATE TABLE fn.${table} (id int)`);
    try {
      await assert.rejects(db.migrate(), (e: unknown) => {
        assert.match(String(e), new RegExp(table));
        return true;
      });
      await assert.rejects(verifyDatabase(db.app, DEMO_DB, ENVIRONMENT), new RegExp(`fn.*${table}`));
    } finally {
      await db.owner.unsafe(`DROP TABLE fn.${table}`);
    }
  });
});

/** What only a Flyway run writes in its history. Last: these change the database's. */
describe('startup check, after other Flyway runs', () => {
  const verify = (folder: string) => verifyDatabase(db.app, folder, ENVIRONMENT);

  test('a function edited and migrated again: its last run counts', async () => {
    const folder = db.copyDb();
    appendFileSync(join(folder, 'functions', 'R__2_020_hello.sql'), '-- edited\n');
    await db.migrate(folder);
    assert.ok((await verify(folder)) > 0);
    await assertNotUpToDate(DEMO_DB, /R__2_020_hello\.sql: changed since it was applied/);
    await db.migrate();
    assert.ok((await verify(DEMO_DB)) > 0);
  });

  test('a migration that failed is still pending: Flyway keeps no row of it, in a transaction or not', async () => {
    for (const sql of ['SELECT no_such_column;', 'VACUUM public.no_such_table;']) {
      const folder = db.copyDb();
      writeFileSync(join(folder, 'migrations', 'V999__fails.sql'), sql);
      await assert.rejects(db.migrate(folder), /V999__fails\.sql/);
      await assertNotUpToDate(folder, /V999__fails\.sql: pending migration/);
      assert.ok((await verify(DEMO_DB)) > 0, sql);
    }
  });

  test('a migration a newer release applied is ignored', async () => {
    const newer = db.copyDb();
    writeFileSync(join(newer, 'migrations', 'V999__newer_release.sql'), 'SELECT 1;\n');
    await db.migrate(newer);
    assert.ok((await verify(DEMO_DB)) > 0);
  });

  test("a database Flyway took over (baseline): the migrations up to the baseline's version count as applied", async () => {
    await db.owner`DROP TABLE public.flyway_schema_history`;
    await db.migrate(DEMO_DB, { FLYWAY_BASELINE_ON_MIGRATE: 'true', FLYWAY_BASELINE_VERSION: '6' });
    const versioned = () => db.owner`SELECT version, type FROM public.flyway_schema_history WHERE version IS NOT NULL ORDER BY installed_rank`;
    assert.deepEqual((await versioned()).map((row) => ({ ...row })), [{ version: '6', type: 'BASELINE' }]);
    // V1 to V6: Flyway ignores them, and so does the check.
    assert.ok((await verify(DEMO_DB)) > 0);

    // The ones after it: pending until Flyway runs them.
    const folder = db.copyDb();
    writeFileSync(join(folder, 'migrations', 'V7__after_baseline.sql'), 'SELECT 1;\n');
    await assert.rejects(verify(folder), (e: unknown) => {
      assert.deepEqual((e as DatabaseNotUpToDateError).problems, ['V7__after_baseline.sql: pending migration (not applied yet)']);
      return true;
    });
    await db.migrate(folder);
    assert.equal((await versioned()).at(-1)!.version, '7');
    assert.ok((await verify(folder)) > 0);
  });
});
