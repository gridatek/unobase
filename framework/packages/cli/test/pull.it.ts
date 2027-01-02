/**
 * `unobase pull` (docs/deploy/copy-production.md), with Docker: production's database copied to this machine without its
 * personal data. Production is a second database of the project's own PostgreSQL, read with an account that only reads.
 * Every personal value in it has REAL in it: nothing here may.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';

import postgres from 'postgres';

const MAIN = resolve(import.meta.dirname, '../src/main.ts');
/** On a developer's machine, no project of theirs has this name. */
const CRM = `ub-it-crm-${process.pid}`;
const LOCAL = CRM.replaceAll('-', '_');

const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8' }).stdout.trim();

const TABLES = `
CREATE EXTENSION citext SCHEMA public;
ALTER TABLE ub.users ADD COLUMN phone_number text;
-- A plugin's.
CREATE TABLE ub.organizations (
    id   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    name text        NOT NULL,
    kind varchar(10) NOT NULL CHECK (kind IN ('school', 'company')),
    tags text[]      NOT NULL
);
CREATE TABLE public.customers (
    id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id    uuid        REFERENCES ub.users (id),
    name       text        NOT NULL,
    email      public.citext NOT NULL UNIQUE,
    phone      text,
    birth_date date,
    status     text        NOT NULL CHECK (status IN ('new', 'regular')),
    initials   text        GENERATED ALWAYS AS (left(name, 6)) STORED,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.orders (
    id          bigint  GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    customer_id bigint  NOT NULL REFERENCES public.customers (id),
    "Note"      text,
    details     jsonb   NOT NULL DEFAULT '{}',
    total       integer NOT NULL,
    photo_id    uuid    REFERENCES ub.files (id)
);
CREATE TABLE public.categories (
    id        integer PRIMARY KEY,
    parent_id integer REFERENCES public.categories (id),
    title     text    NOT NULL
);
INSERT INTO public.categories VALUES (1, NULL, 'Written by the migration');
CREATE TABLE public.page_views (address inet, seen_at timestamptz NOT NULL DEFAULT now());
CREATE MATERIALIZED VIEW public.totals AS SELECT customer_id, sum(total) AS total FROM public.orders GROUP BY 1;
CREATE FUNCTION public.no_more_orders() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
    RAISE EXCEPTION 'A trigger ran on the copied rows';
END $$;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.page_views ENABLE ROW LEVEL SECURITY;
SELECT ub.audit_changes('public.customers');
`;

const DATA = `
INSERT INTO ub.users (id, name, email, email_verified, image, role, banned, ban_reason, two_factor_enabled, locale, phone_number) VALUES
    ('00000000-0000-0000-0000-00000000000a', 'REAL Ada', 'ada@REAL.dev', true, 'https://REAL.dev/ada.png', 'admin', NULL, NULL, true, 'fr', 'REAL 1'),
    ('00000000-0000-0000-0000-00000000000b', 'REAL Bob', 'bob@REAL.dev', false, NULL, NULL, true, 'REAL reason', NULL, NULL, NULL);
INSERT INTO ub.accounts (account_id, provider_id, user_id, access_token, password, updated_at)
    SELECT 'REAL ' || id, 'credential', id, 'REAL token', 'REAL hash', now() FROM ub.users;
INSERT INTO ub.sessions (token, expires_at, updated_at, ip_address, user_agent, user_id)
    SELECT 'REAL ' || id, now() + interval '1 day', now(), 'REAL ip', 'REAL agent', id FROM ub.users;
INSERT INTO ub.two_factors (secret, backup_codes, user_id) SELECT 'REAL secret', 'REAL codes', id FROM ub.users;
INSERT INTO ub.verifications (identifier, value, expires_at) VALUES ('REAL reset', 'REAL', now() + interval '1 day');
INSERT INTO ub.push_subscriptions (user_id, endpoint, p256dh, auth, public_key) SELECT id, 'https://push.REAL/' || id, 'REAL', 'REAL', 'REAL' FROM ub.users;
INSERT INTO ub.events (channel, event, payload) VALUES ('chat', 'said', '{"text": "REAL"}');
INSERT INTO ub.organizations (name, kind, tags) VALUES ('REAL Ltd', 'company', '{REAL}');
INSERT INTO ub.files (id, owner_id, name, path, store, size, content_type)
    VALUES ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-00000000000a', 'REAL passport.pdf', '00000000-0000-0000-0000-0000000000f1', 'https://s3.REAL/files', 5, 'application/pdf');
INSERT INTO public.customers (user_id, name, email, phone, birth_date, status) VALUES
    ('00000000-0000-0000-0000-00000000000a', 'REAL Ada', 'ada@REAL.dev', 'REAL 1', '1815-12-10', 'regular'),
    (NULL, 'REAL Bob', 'bob@REAL.dev', NULL, NULL, 'new'),
    (NULL, 'REAL Cléo', 'cleo@REAL.dev', E'REAL\\t\\\\ 3', NULL, 'new');
DELETE FROM public.customers WHERE name = 'REAL Bob';
INSERT INTO public.orders (customer_id, "Note", details, total, photo_id) VALUES
    (1, 'REAL: ring twice', '{"to": "REAL"}', 40, '00000000-0000-0000-0000-0000000000f1'), (3, NULL, '{}', 2, NULL);
INSERT INTO public.categories VALUES (3, NULL, 'Éclairs \\ tabs	here'), (2, 3, 'Children first');
INSERT INTO public.categories SELECT n, 2, repeat('a long title ', 15) || n FROM generate_series(100, 50000) n;
INSERT INTO public.page_views (address) VALUES ('203.0.113.7');
REFRESH MATERIALIZED VIEW public.totals;
SELECT ub.enqueue_job('send_reminder', '{"to": "REAL"}');
`;

const REPLACED = `
pull:
  replace:
    ub.users:
      phone_number: "'+3360000' || right(id::text, 4)"
    ub.organizations:
      name: "'Organization'"
      tags: "'{}'"
    public.customers:
      name: "'Customer ' || id"
      email: "'customer-' || id || '@example.com'"
      phone: null
      birth_date: date_trunc('year', birth_date)
    public.orders:
      Note: null
      details: "'{}'"
    public.categories:
      title: title
  empty:
    - public.page_views
`;

describe('unobase pull', () => {
  let root: string;
  let crm: string;
  let port: number;
  let password: string;
  let written: string;

  const unobase = (args: string[], answer = '', env: NodeJS.ProcessEnv = {}) => {
    const run = spawnSync(process.execPath, [MAIN, ...args], {
      cwd: crm,
      encoding: 'utf8',
      input: answer,
      timeout: 180_000,
      env: { ...process.env, LIVE_USER: 'copier', LIVE_PASSWORD: 'copier-secret', ...env },
    });
    return { code: run.status, output: run.stdout + run.stderr };
  };
  const succeeds = (args: string[], answer = '', env: NodeJS.ProcessEnv = {}): string => {
    const { code, output } = unobase(args, answer, env);
    assert.equal(code, 0, output);
    return output;
  };
  const refusal = (args: string[], answer = '', env: NodeJS.ProcessEnv = {}): string => {
    const { code, output } = unobase(args, answer, env);
    assert.equal(code, 1, output);
    return output;
  };
  const pull = ['pull', '--env', 'production'];

  /** Rows of one of the two databases, read as its owner. */
  const read = async (database: string, sql: string): Promise<unknown[]> => {
    const db = postgres({ host: 'localhost', port, database, username: `${LOCAL}_owner`, password, max: 1, onnotice: () => {} });
    try {
      return [...(await db.unsafe(sql))];
    } finally {
      await db.end();
    }
  };
  const databases = async () =>
    (await read('postgres', 'SELECT datname FROM pg_database WHERE NOT datistemplate ORDER BY 1')).map((row) => (row as { datname: string }).datname);
  const settings = (more: string) => writeFileSync(join(crm, 'unobase.yaml'), written + more);
  const migration = (file: string, sql: string) => writeFileSync(join(crm, 'db', 'migrations', file), sql);

  before(async () => {
    root = mkdtempSync(join(tmpdir(), 'unobase-pull-'));
    crm = join(root, 'crm', 'unobase');
    mkdirSync(crm, { recursive: true });
    writeFileSync(join(root, 'crm', 'package.json'), JSON.stringify({ name: CRM }));
    succeeds(['init']);
    const local = readFileSync(join(crm, 'unobase-local.yaml'), 'utf8');
    port = Number(/^ {2}port: (\d+)/m.exec(local.slice(local.indexOf('\ndb:')))![1]);
    password = /migration-password: (\S+)/.exec(local)![1]!;
    writeFileSync(join(crm, 'unobase-local.yaml'), `${local}migrate:\n  runner: docker\n`);
    // Flyway in its image where a container reaches the machine's localhost (Linux, CI), else its command line.
    writeFileSync(
      join(crm, 'unobase-production.yaml'),
      `db:\n  host: localhost\n  port: ${port}\n  name: live\n  ssl: disable\n  migration-user: \${LIVE_USER}\n  migration-password: \${LIVE_PASSWORD}\n` +
        `  app-user: live_app\n  app-password: \${LIVE_APP_PASSWORD}\nmigrate:\n  runner: ${process.platform === 'linux' ? 'docker' : 'download'}\n`,
    );
    written = readFileSync(join(crm, 'unobase.yaml'), 'utf8');
    migration('V1__tables.sql', TABLES);
    writeFileSync(
      join(crm, 'db', 'seeds', 'local', 'R__4_010_developer.sql'),
      "INSERT INTO ub.users (name, email, email_verified) VALUES ('Developer', 'dev@example.com', true) ON CONFLICT DO NOTHING;\n",
    );
    succeeds(['up']);
    await read(LOCAL, "INSERT INTO public.categories VALUES (99, NULL, 'Mine, on this machine')");
    await read(LOCAL, "CREATE ROLE live_owner LOGIN CREATEROLE SUPERUSER PASSWORD 'owner-secret'");
    await read(LOCAL, 'CREATE DATABASE live OWNER live_owner');
    succeeds(['migrate'], '', { UB_ENV: 'production', LIVE_USER: 'live_owner', LIVE_PASSWORD: 'owner-secret', LIVE_APP_PASSWORD: 'app-secret' });
    // The guide's account, which only reads.
    await read('live', "CREATE ROLE copier LOGIN PASSWORD 'copier-secret' BYPASSRLS IN ROLE pg_read_all_data");
    await read('live', DATA);
    // Somebody made it by hand in production: no migration has it.
    await read('live', "SET ROLE live_owner; CREATE TABLE public.by_hand (id integer); ALTER TABLE public.customers ADD COLUMN by_hand integer");
  });

  after(() => {
    docker('compose', '-p', CRM, 'down', '-v');
    docker('volume', 'rm', `${CRM}_postgres-data`);
    docker('image', 'rm', `${CRM}-postgres`);
    rmSync(root, { recursive: true, force: true });
  });

  test('it copies another environment, here: none, this one, or the same database is refused', async () => {
    assert.match(refusal(['pull']), /unobase pull --env <name>/);
    assert.match(refusal(['pull', '--env', 'local']), /local is this machine/);
    // An account that policies would show a part of the rows.
    await read('live', "CREATE ROLE limited LOGIN PASSWORD 'limited-secret' IN ROLE pg_read_all_data");
    settings(REPLACED);
    assert.match(refusal(pull, 'yes\n', { LIVE_USER: 'limited', LIVE_PASSWORD: 'limited-secret' }), /public\.categories: .*row-level security.*BYPASSRLS/s);
    // Settings that name this machine's own database, by whatever address.
    const live = readFileSync(join(crm, 'unobase-production.yaml'), 'utf8');
    writeFileSync(join(crm, 'unobase-production.yaml'), live.replace('host: localhost', 'host: 127.0.0.1').replace('name: live', `name: ${LOCAL}`));
    try {
      assert.match(refusal(pull, 'yes\n'), /production and local are the same database/);
    } finally {
      writeFileSync(join(crm, 'unobase-production.yaml'), live);
    }
    assert.deepEqual(await read(LOCAL, 'SELECT title FROM public.categories WHERE id = 99'), [{ title: 'Mine, on this machine' }]);
  });

  test('a column that may hold personal data must be said; the lines to paste replace them all', () => {
    settings('');
    const said = refusal(pull, 'yes\n');
    const lines = said.slice(said.indexOf('\npull:'));
    assert.match(lines, /public\.customers:/);
    // A closed list, an id, a date and a computed column hold none; a birth date does.
    assert.match(lines, /ub\.organizations:\s+name: "'name ' \|\| id"\s+tags: "'\{\}'"\s/);
    assert.doesNotMatch(lines, /kind|status|user_id|created_at|initials|total/);
    assert.match(lines, /birth_date: null/);
    settings(lines);
    const asked = refusal(pull);
    assert.match(asked, /public\.customers \(name, email, phone, birth_date\)/);
    settings(REPLACED.replace('ub.users:', 'ub.users:\n      email: email'));
    assert.match(refusal(pull, 'yes\n'), /ub\.users\.email: Unobase replaces it itself/);
  });

  test('it says what it will do, and changes nothing without a yes', async () => {
    settings(REPLACED.replace('page_views', 'page_views\n    - public.page_vews'));
    for (const answer of ['', '\n', 'no\n']) {
      const asked = refusal(pull, answer);
      assert.match(asked, new RegExp(`live at localhost:${port}`));
      assert.match(asked, new RegExp(`${LOCAL} at localhost:${port}.*deleted`));
      assert.match(asked, /as it is.*public\.categories \(id, parent_id, title\)/i);
      assert.match(asked, /empty.*public\.page_views/i);
      assert.match(asked, /not in production.*public\.page_vews/i);
      assert.match(asked, /Nothing was changed/);
    }
    assert.deepEqual(await read(LOCAL, 'SELECT title FROM public.categories WHERE id = 99'), [{ title: 'Mine, on this machine' }]);
    assert.ok(!(await databases()).some((name) => name.includes('pull')));
  });

  test("a copy that can't be made: why, and this machine's database is as it was", async () => {
    // An unrelated database with the name an earlier version used for its temporary copy.
    await read('postgres', `CREATE DATABASE ${LOCAL}_unobase_pull`);
    const before = await databases();
    const fails = async (config: string, why: RegExp) => {
      settings(config);
      assert.match(refusal(pull, 'yes\n'), why);
      assert.deepEqual(await read(LOCAL, 'SELECT title FROM public.categories WHERE id = 99'), [{ title: 'Mine, on this machine' }]);
      assert.deepEqual(await databases(), before);
    };
    // The third row's, once the first ones are on their way.
    await fails(REPLACED.replace("'Customer ' || id", '(1 / (3 - id))::text'), /public\.customers: division by zero/);
    await fails(REPLACED.replace("'Customer ' || id", 'null'), /public\.customers: .*"name".*not-null/);
    // Told before the question.
    await fails(REPLACED.replace("'Customer ' || id", 'Customer'), /^unobase: public\.customers: .*does not exist.*'text'/);
    // Its rows are named by the orders'.
    await fails(REPLACED.replace('page_views', 'page_views\n    - public.customers'), /public\.orders.*foreign key/s);
    await read('postgres', `DROP DATABASE ${LOCAL}_unobase_pull`);
  });

  test('the copy: every row, nothing personal, and what this branch adds to it', async () => {
    settings(REPLACED);
    // Not in production yet: it runs on production's rows.
    migration('V2__shown_name.sql', "ALTER TABLE public.customers ADD COLUMN shown_name text;\nUPDATE public.customers SET shown_name = name || ' (' || status || ')';\n");
    writeFileSync(
      join(crm, 'db', 'functions', 'R__2_010_no_more_orders.sql'),
      'CREATE OR REPLACE TRIGGER no_more_orders BEFORE INSERT ON public.orders FOR EACH ROW EXECUTE FUNCTION public.no_more_orders();\n',
    );
    // A backend that runs meanwhile.
    const backend = postgres({ host: 'localhost', port, database: LOCAL, username: `${LOCAL}_owner`, password, max: 1, onnotice: () => {} });
    await backend`SELECT 1`;
    let output: string;
    try {
      output = succeeds(pull, 'yes\n');
      // The command ran in the way of this process, which hears only now that it was cut off.
      await setTimeout(100);
      assert.equal((await backend`SELECT count(*)::int AS rows FROM public.customers`)[0]!['rows'], 2);
    } finally {
      await backend.end();
    }
    assert.match(output, /public\.customers\s+2/);
    assert.match(output, /public\.categories\s+49,904/);
    assert.match(output, /by_hand.*no migration/s);

    assert.deepEqual(await read(LOCAL, "SELECT id, user_id, name, email, phone, birth_date::text, status, initials, shown_name FROM public.customers ORDER BY id"), [
      { id: '1', user_id: '00000000-0000-0000-0000-00000000000a', name: 'Customer 1', email: 'customer-1@example.com', phone: null, birth_date: '1815-01-01', status: 'regular', initials: 'Custom', shown_name: 'Customer 1 (regular)' },
      { id: '3', user_id: null, name: 'Customer 3', email: 'customer-3@example.com', phone: null, birth_date: null, status: 'new', initials: 'Custom', shown_name: 'Customer 3 (new)' },
    ]);
    const categories = "SELECT count(*)::int, md5(string_agg(c::text, ' ' ORDER BY id)) FROM public.categories c";
    assert.deepEqual(await read(LOCAL, categories), await read('live', categories));
    assert.deepEqual(await read(LOCAL, 'SELECT * FROM public.totals ORDER BY 1'), [{ customer_id: '1', total: '40' }, { customer_id: '3', total: '2' }]);
    assert.deepEqual(await read(LOCAL, 'SELECT name, email, image, role, banned, ban_reason, two_factor_enabled, locale, phone_number FROM ub.users ORDER BY email'), [
      { name: 'User 00000000', email: '00000000-0000-0000-0000-00000000000a@example.com', image: null, role: 'admin', banned: null, ban_reason: null, two_factor_enabled: false, locale: 'fr', phone_number: '+3360000000a' },
      { name: 'User 00000000', email: '00000000-0000-0000-0000-00000000000b@example.com', image: null, role: null, banned: true, ban_reason: null, two_factor_enabled: false, locale: null, phone_number: '+3360000000b' },
      { name: 'Developer', email: 'dev@example.com', image: null, role: null, banned: null, ban_reason: null, two_factor_enabled: null, locale: null, phone_number: null },
    ]);
    assert.deepEqual(await read(LOCAL, 'SELECT name, kind, tags FROM ub.organizations'), [{ name: 'Organization', kind: 'company', tags: [] }]);
    assert.deepEqual(await read(LOCAL, 'SELECT name, size, content_type FROM ub.files'), [{ name: 'file-00000000.pdf', size: '5', content_type: 'application/pdf' }]);
    // What would act in the users' name, or tell who they are: none of it.
    for (const table of ['accounts', 'sessions', 'two_factors', 'verifications', 'push_subscriptions', 'events', 'jobs']) {
      assert.deepEqual(await read(LOCAL, `SELECT count(*)::int AS rows FROM ub.${table}`), [{ rows: 0 }], table);
    }
    // This branch's migration changed the copied rows, nothing else did.
    const changes = "SELECT change, count(*)::int AS rows FROM ub.audit_log GROUP BY 1 ORDER BY 1";
    assert.deepEqual(await read(LOCAL, changes), [{ change: 'update', rows: 2 }]);
    assert.deepEqual(await read(LOCAL, 'SELECT count(*)::int AS rows FROM public.page_views'), [{ rows: 0 }]);
    const dump = spawnSync('docker', ['compose', '-p', CRM, 'exec', '-T', 'postgres', 'pg_dumpall'], { encoding: 'utf8', maxBuffer: 1e9 }).stdout;
    const here = dump.slice(dump.indexOf(`\\connect ${LOCAL}`)).split('\n\\connect ')[0]! + '\n';
    assert.match(here, /Customer 3/);
    assert.deepEqual(here.split('\n').filter((line) => line.includes('REAL')), []);

    // A new row's number follows, and what the tables check and record is on again.
    assert.deepEqual(await read(LOCAL, "INSERT INTO public.customers (name, email, status) VALUES ('New', 'new@example.com', 'new') RETURNING id"), [{ id: '4' }]);
    assert.deepEqual(await read(LOCAL, changes), [{ change: 'insert', rows: 1 }, { change: 'update', rows: 2 }]);
    await assert.rejects(read(LOCAL, "INSERT INTO public.customers (user_id, name, email, status) VALUES (gen_random_uuid(), 'New', 'other@example.com', 'new')"), /foreign key/);
    await assert.rejects(read(LOCAL, 'INSERT INTO public.orders (customer_id, total) VALUES (1, 1)'), /A trigger ran/);
    assert.deepEqual((await databases()).filter((name) => name.includes('pull')), []);
    // Production is as it was, and the next migrate has nothing to do.
    assert.deepEqual(await read('live', 'SELECT count(*)::int AS rows FROM ub.jobs'), [{ rows: 1 }]);
    assert.match(succeeds(['migrate']), /Schema "public" is up to date/);
  });

  test("production ahead of this project's files: to get them first", async () => {
    await read('live', "INSERT INTO public.flyway_schema_history SELECT 50, '9', 'later', 'SQL', 'V9__later.sql', 1, 'live_owner', now(), 1, true");
    assert.match(refusal(pull, 'yes\n'), /V9__later\.sql.*git pull/s);
    await read('live', "DELETE FROM public.flyway_schema_history WHERE version = '9'");
  });
});
