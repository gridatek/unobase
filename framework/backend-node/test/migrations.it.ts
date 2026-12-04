/**
 * Integration tests on a real PostgreSQL, migrated by the real Flyway image (the same image and settings as the
 * Compose migrate service), using the demo project's db/ folder. Needs Docker. Run: npm run integration-test.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { promisify } from 'node:util';

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgres from 'postgres';
import { Network, type StartedNetwork } from 'testcontainers';

import { dbFor, type Sql } from '../src/db.ts';
import { DatabaseNotUpToDateError, verifyDatabase } from '../src/migrations/check.ts';
import { findScripts, locations } from '../src/migrations/scripts.ts';
import { start } from '../src/server.ts';

const FLYWAY_IMAGE = 'flyway/flyway:13.13.0-alpine';
const DEMO_DB = resolve(import.meta.dirname, '../../../projects/demo/db');
const APP_USER = 'demo_app';
const APP_PASSWORD = 'demo_app_test';
const ENVIRONMENT = 'local';

let network: StartedNetwork;
let pg: StartedPostgreSqlContainer;
let owner: Sql;
let app: Sql;
const temp: string[] = [];

/** Runs `flyway migrate` in a container, like the Compose migrate service. Rejects with Flyway's output. */
async function migrate(db = DEMO_DB): Promise<string> {
  const locations = ['callbacks', 'migrations', 'functions', 'policies', 'seeds/shared', `seeds/${ENVIRONMENT}`]
    .map((folder) => `filesystem:/db/${folder}`)
    .join(',');
  const env = {
    FLYWAY_URL: `jdbc:postgresql://postgres:5432/${pg.getDatabase()}`,
    FLYWAY_USER: pg.getUsername(),
    FLYWAY_PASSWORD: pg.getPassword(),
    FLYWAY_LOCATIONS: locations,
    FLYWAY_DEFAULT_SCHEMA: 'private',
    FLYWAY_SCHEMAS: 'private',
    FLYWAY_CREATE_SCHEMAS: 'true',
    FLYWAY_PLACEHOLDERS_APP_USER: APP_USER,
    FLYWAY_PLACEHOLDERS_APP_PASSWORD: APP_PASSWORD,
    REDGATE_DISABLE_TELEMETRY: 'true',
  };
  const args = ['run', '--rm', '--network', network.getName(), '--mount', `type=bind,src=${db},dst=/db,readonly`];
  for (const [name, value] of Object.entries(env)) {
    args.push('-e', `${name}=${value}`);
  }
  args.push(FLYWAY_IMAGE, 'migrate');
  try {
    const { stdout, stderr } = await promisify(execFile)('docker', args, { maxBuffer: 10 * 1024 * 1024 });
    return stdout + stderr;
  } catch (e) {
    const { stdout = '', stderr = '' } = e as { stdout?: string; stderr?: string };
    throw new Error(`flyway migrate failed:\n${stdout}${stderr}`);
  }
}

/** A copy of the demo's db/ folder, to change files without touching the real ones. */
function copyDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'monobase-db-'));
  temp.push(dir);
  cpSync(DEMO_DB, dir, { recursive: true });
  return dir;
}

function pool(user: string, password: string, max = 2): Sql {
  return postgres({
    host: pg.getHost(),
    port: pg.getPort(),
    database: pg.getDatabase(),
    username: user,
    password,
    max,
    onnotice: () => {},
  });
}

async function assertNotUpToDate(db: string, pattern: RegExp): Promise<void> {
  await assert.rejects(verifyDatabase(app, db, ENVIRONMENT), (e: unknown) => {
    assert.ok(e instanceof DatabaseNotUpToDateError, String(e));
    assert.match(e.message, /not up to date/);
    assert.match(e.message, pattern);
    return true;
  });
}

before(async () => {
  network = await new Network().start();
  pg = await new PostgreSqlContainer('postgres:19').withNetwork(network).withNetworkAliases('postgres').start();
  await migrate();
  owner = pool(pg.getUsername(), pg.getPassword());
  app = pool(APP_USER, APP_PASSWORD);
});

after(async () => {
  await app?.end();
  await owner?.end();
  await pg?.stop();
  await network?.stop();
  for (const dir of temp) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('checksums', () => {
  test("Node's checksum equals the one Flyway stored, for every script in db/", async () => {
    const stored = await owner<{ script: string; checksum: number }[]>`
      SELECT DISTINCT ON (script) script, checksum
      FROM private.flyway_schema_history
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
});

describe('startup check', () => {
  test('an up-to-date database passes', async () => {
    assert.ok((await verifyDatabase(app, DEMO_DB, ENVIRONMENT)) > 0);
  });

  test('a pending migration is reported', async () => {
    const db = copyDb();
    writeFileSync(join(db, 'migrations', 'V999__pending_change.sql'), 'SELECT 1;\n');
    await assertNotUpToDate(db, /V999__pending_change\.sql: pending migration/);
  });

  test('a changed function is reported', async () => {
    const db = copyDb();
    appendFileSync(join(db, 'functions', 'R__1_020_hello.sql'), '-- edited\n');
    await assertNotUpToDate(db, /R__1_020_hello\.sql: changed since it was applied/);
  });

  test('an edited applied migration is reported', async () => {
    const db = copyDb();
    appendFileSync(join(db, 'migrations', 'V3__create_projects.sql'), '-- edited\n');
    await assertNotUpToDate(db, /V3__create_projects\.sql: changed after it was applied/);
  });

  test('a deleted function is reported', async () => {
    const db = copyDb();
    rmSync(join(db, 'functions', 'R__1_020_hello.sql'));
    await assertNotUpToDate(db, /R__1_020_hello\.sql: applied to the database but not found locally/);
  });

  test('a line ending change is not a change (like Flyway)', async () => {
    const db = copyDb();
    const file = join(db, 'functions', 'R__1_020_hello.sql');
    writeFileSync(file, readFileSync(file, 'utf8').replace(/\r?\n/g, '\r\n'));
    assert.ok((await verifyDatabase(app, db, ENVIRONMENT)) > 0);
  });

  test('a database that was never migrated is reported', async () => {
    await owner.unsafe('CREATE DATABASE never_migrated');
    const empty = postgres({
      host: pg.getHost(),
      port: pg.getPort(),
      database: 'never_migrated',
      username: APP_USER,
      password: APP_PASSWORD,
      max: 1,
    });
    try {
      await assert.rejects(verifyDatabase(empty, DEMO_DB, ENVIRONMENT), /flyway_schema_history does not exist/);
    } finally {
      await empty.end();
    }
  });
});

describe('request roles', () => {
  test('anon, authenticated with the user id, or the app account; nothing leaks between transactions', async () => {
    const single = pool(APP_USER, APP_PASSWORD, 1);
    const db = dbFor(single);
    try {
      const userId = '7b0c1a52-3f1e-4c55-9a59-2f7f4b0f6a01';
      const asAnon = await db.asUser(null, async (tx) => (await tx`SELECT current_user AS role`)[0]!.role);
      assert.equal(asAnon, 'anon');

      const asUser = await db.asUser(userId, async (tx) => (
        await tx`SELECT current_user AS role, current_setting('app.user_id', true) AS id`
      )[0]!);
      assert.deepEqual({ ...asUser }, { role: 'authenticated', id: userId });

      // Same (single) connection afterwards: back to the app account, no user id.
      const asSystem = await db.asSystem(async (tx) => (
        await tx`SELECT current_user AS role, coalesce(current_setting('app.user_id', true), '') AS id`
      )[0]!);
      assert.deepEqual({ ...asSystem }, { role: APP_USER, id: '' });
    } finally {
      await db.close();
    }
  });
});

describe('server', () => {
  const env = () => ({
    BACKEND_PORT: '0',
    DB_HOST: pg.getHost(),
    DB_PORT: String(pg.getPort()),
    DB_NAME: pg.getDatabase(),
    DB_APP_USER: APP_USER,
    DB_APP_PASSWORD: APP_PASSWORD,
    MONOBASE_DB_LOCATION: DEMO_DB,
  });

  test('starts on an up-to-date database and reports healthy', async () => {
    const server = await start({ env: env(), handleSignals: false });
    try {
      const response = await fetch(`http://localhost:${server.port}/actuator/health`);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { status: 'UP' });
    } finally {
      await server.close();
    }
  });

  test('refuses to start when the database is not up to date', async () => {
    const db = copyDb();
    writeFileSync(join(db, 'migrations', 'V999__pending_change.sql'), 'SELECT 1;\n');
    await assert.rejects(
      start({ env: { ...env(), MONOBASE_DB_LOCATION: db }, handleSignals: false }),
      /V999__pending_change\.sql/,
    );
  });
});

describe('the public schema rule', () => {
  test('a table in public makes the migration fail and the app refuse to start', async () => {
    const table = `oops_${crypto.randomUUID().replaceAll('-', '')}`;
    await owner.unsafe(`CREATE TABLE public.${table} (id int)`);
    try {
      await assert.rejects(migrate(), (e: unknown) => {
        assert.match(String(e), new RegExp(table));
        return true;
      });
      await assert.rejects(verifyDatabase(app, DEMO_DB, ENVIRONMENT), new RegExp(`public.*${table}`));
    } finally {
      await owner.unsafe(`DROP TABLE public.${table}`);
    }
  });
});
