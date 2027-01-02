/**
 * The unobase command on a builder's projects, with Docker (docs/get-started/cli.md, "Running a project"): up, migrate and
 * db-reset, and what they say when something is wrong. The migrations run in Flyway's image, but for another server's, off Linux: its command line.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';

import { ownAuthority } from '../../testing/src/tls.ts';
import { checkPorts } from '../src/docker.ts';
import { findProject } from '../src/project.ts';

const MAIN = resolve(import.meta.dirname, '../src/main.ts');
/** On a developer's machine, no project of theirs has this name. */
const SHOP = `ub-it-shop-${process.pid}`;
const MARKET = `ub-it-market-${process.pid}`;
const DEPLOYED = `ub-it-deployed-${process.pid}`;

const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8' }).stdout.trim();

describe('up, migrate and db-reset', () => {
  let root: string;
  let shop: string;

  /** `unobase <args>` in a Unobase folder: its exit code, and all it printed. */
  const unobase = (folder: string, args: string[], env: NodeJS.ProcessEnv = {}) => {
    const run = spawnSync(process.execPath, [MAIN, ...args], { cwd: folder, encoding: 'utf8', env: { ...process.env, ...env } });
    return { code: run.status, output: run.stdout + run.stderr };
  };
  const succeeds = (folder: string, args: string[], env: NodeJS.ProcessEnv = {}): string => {
    const { code, output } = unobase(folder, args, env);
    assert.equal(code, 0, output);
    return output;
  };
  /** What it says last, once it has failed. */
  const refusal = (folder: string, args: string[], env: NodeJS.ProcessEnv = {}): string => {
    const { code, output } = unobase(folder, args, env);
    assert.equal(code, 1, output);
    return output.slice(`\n${output}`.lastIndexOf('\nunobase: '));
  };

  /** A new project named `name` in `path`: its Unobase folder. */
  const project = (path: string, name: string): string => {
    const folder = join(root, path, 'unobase');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(root, path, 'package.json'), JSON.stringify({ name }));
    succeeds(folder, ['init']);
    const local = join(folder, 'unobase-local.yaml');
    writeFileSync(local, `${readFileSync(local, 'utf8')}migrate:\n  runner: docker\n`);
    return folder;
  };
  const edit = (folder: string, file: string, change: (text: string) => string) =>
    writeFileSync(join(folder, file), change(readFileSync(join(folder, file), 'utf8')));
  const migration = (folder: string, file: string, sql: string) => writeFileSync(join(folder, 'db', 'migrations', file), sql);
  /** The first port of its block. */
  const block = (folder: string) => Number(/localhost:(\d+)/.exec(readFileSync(join(folder, 'unobase-local.yaml'), 'utf8'))![1]);
  const query = (folder: string, name: string, sql: string) => {
    const id = name.replaceAll('-', '_');
    return succeeds(folder, ['compose', 'exec', '-T', 'postgres', 'psql', '-U', `${id}_owner`, '-d', id, '-Atc', sql]).trim();
  };

  /** The project's services, as Docker Compose reads them. */
  const servicesOf = (folder: string) => {
    const said = succeeds(folder, ['compose', 'config', '--format', 'json']);
    return JSON.parse(said.slice(said.indexOf('{'), said.lastIndexOf('}') + 1)).services;
  };

  before(() => {
    root = mkdtempSync(join(tmpdir(), 'unobase-commands-'));
    shop = project('shop', SHOP);
    migration(shop, 'V1__create_notes.sql', "CREATE TABLE public.notes (text text);\nCOMMENT ON TABLE public.notes IS 'Of ${name}';\nINSERT INTO public.notes VALUES ('mine');\nALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;\n");
  });

  after(() => {
    for (const name of [SHOP, MARKET]) docker('compose', '-p', name, 'down', '-v');
    docker('rm', '-f', '-v', DEPLOYED, `${DEPLOYED}-older`);
    docker('volume', 'rm', `${SHOP}_postgres-data`, `${MARKET}_postgres-data`);
    docker('image', 'rm', `${SHOP}-postgres`, `${MARKET}-postgres`, `${SHOP}-own:19`);
    rmSync(root, { recursive: true, force: true });
  });

  test("up: this machine's database, whatever UB_ENV says; it names it, and ends with where everything is", () => {
    const output = succeeds(shop, ['up'], { UB_ENV: 'staging' });
    const port = block(shop);
    assert.doesNotMatch(output, /tested on/);
    assert.match(output, new RegExp(`Migrating local: ${SHOP.replaceAll('-', '_')} at localhost:${port + 2}$`, 'm'));
    const end = output.slice(output.lastIndexOf('Running'));
    assert.match(end, new RegExp(`localhost:${port + 2}/${SHOP.replaceAll('-', '_')}`));
    assert.match(end, new RegExp(`http://localhost:${port + 5}`));
    assert.match(end, new RegExp(`http://localhost:${port + 4}`));
    assert.equal(query(shop, SHOP, 'SELECT text FROM public.notes'), 'mine');
    assert.equal(query(shop, SHOP, "SELECT obj_description('public.notes'::regclass)"), 'Of ${name}');
    // The old names that Chrome and Node give (docs/database/dates.md): not in PostgreSQL's own image.
    assert.equal(query(shop, SHOP, "SELECT CAST('2026-12-30 09:00' AS timestamp) AT TIME ZONE 'Asia/Calcutta' = '2026-12-30T03:30Z'"), 't');
  });

  test('the local backup and restore commands in the guide', () => {
    const compose = (...args: string[]) => succeeds(shop, ['compose', ...args]);
    const pg = (...args: string[]) => compose('exec', '-T', 'postgres', ...args);
    query(shop, SHOP, "UPDATE public.notes SET text = 'saved before reset'");
    pg('pg_dump', '--format=custom', '--file=/tmp/local.dump');
    compose('cp', 'postgres:/tmp/local.dump', '../../local.dump');
    compose('cp', '../../local.dump', 'postgres:/tmp/check.dump');
    assert.match(pg('pg_restore', '--list', '/tmp/check.dump'), /TABLE DATA public notes/);
    succeeds(shop, ['db-reset']);
    succeeds(shop, ['up']);
    assert.equal(query(shop, SHOP, 'SELECT text FROM public.notes'), 'mine');
    compose('cp', '../../local.dump', 'postgres:/tmp/local.dump');
    pg('sh', '-ec', 'pg_restore --dbname "$PGDATABASE" --clean --if-exists --no-owner --single-transaction /tmp/local.dump');
    succeeds(shop, ['migrate']);
    assert.equal(query(shop, SHOP, 'SELECT text FROM public.notes'), 'saved before reset');
    query(shop, SHOP, "UPDATE public.notes SET text = 'mine'");
  });

  test("the project's own services, on top of the framework's; their paths from its Unobase folder", () => {
    writeFileSync(join(shop, 'compose.yaml'), 'services:\n  search:\n    image: example/search\n    volumes: [./search:/data]\n');
    writeFileSync(join(shop, 'compose.override.yaml'), 'services:\n  search:\n    command: from-the-override\n');
    const services = servicesOf(shop);
    for (const file of ['compose.yaml', 'compose.override.yaml']) rmSync(join(shop, file));
    assert.deepEqual(Object.keys(services).sort(), ['mailpit', 'migrate', 'migrate-framework', 'postgres', 'rustfs', 'search']);
    const { image, command, volumes } = services.search;
    assert.deepEqual([image, command, volumes[0].source], ['example/search', ['from-the-override'], join(shop, 'search')]);
  });

  test("a project's own PostgreSQL image: when it isn't there, never Unobase's under its name", () => {
    const own = `${SHOP}-own:19`;
    const file = join(shop, 'compose.yaml');
    const postgres = (change: string) => {
      writeFileSync(file, `services:\n  postgres:\n    ${change}\n`);
      return servicesOf(shop).postgres;
    };
    try {
      const { image, build } = postgres(`image: ${own}`);
      assert.deepEqual([image, build], [own, undefined]);
      const { code, output } = unobase(shop, ['compose', 'create', '--pull', 'never', 'postgres']); // as when the download fails, without its retries
      assert.notEqual(code, 0, output);
      assert.match(output, /No such image/i);
      assert.equal(docker('image', 'ls', '-q', own), '');

      // Its own Dockerfile too. Any other change keeps Unobase's image.
      const { context, dockerfile_inline } = postgres('build: ./database').build;
      assert.deepEqual([context, dockerfile_inline], [join(shop, 'database'), undefined]);
      const changed = postgres('shm_size: 1gb');
      assert.ok(changed.build && changed.shm_size && !changed.image, JSON.stringify(changed));
    } finally {
      rmSync(file);
    }
  });

  test('migrate.runner: docker or download, and one of them', () => {
    const written = ['unobase.yaml', 'unobase-local.yaml'].map((file) => [file, readFileSync(join(shop, file), 'utf8')] as const);
    try {
      edit(shop, 'unobase-local.yaml', (text) => text.replace('runner: docker', 'runner: podman'));
      assert.match(refusal(shop, ['migrate']), /migrate\.runner must be docker or download, got: podman/);
      for (const [file, text] of written) writeFileSync(join(shop, file), text.replace(/^migrate:\n {2}runner: .*\n/m, ''));
      assert.match(refusal(shop, ['migrate']), /migrate\.runner is not set for local: docker or download/);
    } finally {
      for (const [file, text] of written) writeFileSync(join(shop, file), text);
    }
  });

  test("another project with the same name: refused everywhere, so never this one's database", () => {
    const copy = project('elsewhere', SHOP);
    for (const args of [['up'], ['migrate'], ['down'], ['db-reset'], ['compose', 'ps']]) {
      const said = refusal(copy, args);
      assert.ok(said.includes(shop) && said.includes('project:'), `${args.join(' ')}: ${said}`);
    }
    assert.equal(query(shop, SHOP, 'SELECT text FROM public.notes'), 'mine');
    // Under another name, it is a project like any other; this one can move.
    edit(copy, 'unobase.yaml', (text) => text.replace(`project: ${SHOP}`, `project: ${MARKET}`));
    assert.match(succeeds(copy, ['compose', 'ps', '--quiet']), /^\s*$/);
    const moved = join(root, 'moved', 'unobase');
    mkdirSync(dirname(moved));
    renameSync(shop, moved);
    shop = moved;
    succeeds(shop, ['migrate']);
    assert.equal(query(shop, SHOP, 'SELECT text FROM public.notes'), 'mine');
  });

  test("a new project, without SQL yet: up says so in a line, not Flyway's warnings; psql is there to try some", () => {
    const market = project('new', MARKET);
    const output = succeeds(market, ['up']);
    assert.doesNotMatch(output, /No migrations found|locations set up correctly|Relevant configuration/i);
    assert.match(output, /^No SQL in unobase\/db yet: unobase new migration <name>/m);
    // The history is there for the backend, which reads it.
    const psql = ['compose', 'exec', '-T', 'postgres', 'psql', '-Atc'];
    assert.equal(succeeds(market, [...psql, 'SELECT count(*) FROM public.flyway_schema_history']).trim(), '0');
    // No account nor database to type: its own.
    const id = MARKET.replaceAll('-', '_');
    assert.equal(succeeds(market, [...psql, 'SELECT current_user, current_database()']).trim(), `${id}_owner|${id}`);
    migration(market, 'V1__broken.sql', 'CREATE TABLE;');
    assert.match(refusal(market, ['migrate']), /flyway migrate failed/);
    migration(market, 'V1__broken.sql', 'CREATE TABLE public.fixed ();');
    assert.match(succeeds(market, ['migrate']), /Migrating schema "public" to version "1 - broken"/);
    succeeds(market, ['db-reset']);
  });

  test('up on ports in use: which, by whom and where to change them; nothing started', async () => {
    const market = project('market', MARKET);
    const [own, taken] = [block(market), block(shop)];
    const local = readFileSync(join(market, 'unobase-local.yaml'), 'utf8');
    edit(market, 'unobase-local.yaml', (text) => text.replaceAll(String(own).slice(0, -2), String(taken).slice(0, -2)));
    const said = refusal(market, ['up']);
    assert.match(said, new RegExp(`by ${SHOP}'s services \\(.*\\): ${taken + 2} \\(db\\.port\\), ${taken + 3} `));
    assert.match(said, new RegExp(`docker compose -p ${SHOP} down`));
    assert.match(said, /unobase-local\.yaml/);

    // Any other program, even one only this machine reaches (a dev server).
    writeFileSync(join(market, 'unobase-local.yaml'), local);
    const program = createServer().listen(own + 5, '127.0.0.1');
    await new Promise((done) => program.once('listening', done));
    try {
      assert.match(refusal(market, ['up']), new RegExp(`by another program: ${own + 5} \\(services\\.mailpit\\)$`, 'm'));
    } finally {
      program.close();
    }
    for (const list of [['ps', '-aq'], ['volume', 'ls', '-q']]) {
      assert.equal(docker(...list, '--filter', `label=com.docker.compose.project=${MARKET}`), '');
    }
  });

  test('a port let go a moment later is waited for: Docker Desktop has them a little longer than the services it stopped', async () => {
    const market = findProject(project('leaving', MARKET));
    const port = Number(market.env['services.mailpit']);
    const leaving = `require('node:net').createServer().listen(${port}, () => {
      console.log('listening');
      setTimeout(() => process.exit(), 1500);
    })`;
    await once(spawn(process.execPath, ['-e', leaving]).stdout, 'data');
    checkPorts(market, [port]);
  });

  test('a migration edited, deleted or numbered too low after others ran: what to do, not "run repair"', () => {
    const [first, second] = ['V1__create_notes.sql', 'V3__create_tags.sql'];
    migration(shop, second, 'CREATE TABLE public.tags (id bigint);\n');
    succeeds(shop, ['migrate']);
    const written = readFileSync(join(shop, 'db', 'migrations', first), 'utf8');
    edit(shop, `db/migrations/${first}`, (sql) => `${sql}-- why\n`);
    const edited = refusal(shop, ['migrate']);
    assert.match(edited, new RegExp(`${first}: changed after it was applied`));
    assert.match(edited, /unobase db-reset, then unobase up/);
    rmSync(join(shop, 'db', 'migrations', first));
    assert.match(refusal(shop, ['migrate']), new RegExp(`${first}: applied to the database but not found`));
    migration(shop, first, written);
    migration(shop, 'V2__late.sql', 'SELECT 1;\n');
    assert.match(refusal(shop, ['migrate']), /V2__late\.sql: .*V3 .*next number/);
    rmSync(join(shop, 'db', 'migrations', 'V2__late.sql'));
    succeeds(shop, ['migrate']);
  });

  test('migrate names the tables without row-level security, the views that read past it, and the columns without a time zone, until a migration changes them', () => {
    const warnings = () => succeeds(shop, ['migrate']).split('\n').filter((line) => line.startsWith('unobase: warning: '));
    const [said, ...others] = warnings();
    assert.match(said ?? '', /^unobase: warning: public\.tags: no row-level security: .*FOR SELECT USING \(true\).*#policies/);
    assert.deepEqual(others, []);
    migration(shop, 'V4__tags_for_all.sql', `
      ALTER TABLE public.tags ENABLE ROW LEVEL SECURITY;
      CREATE POLICY everyone_reads ON public.tags FOR SELECT USING (true);
      ALTER TABLE public.tags ADD COLUMN at timestamp, ADD COLUMN times timestamp[], ADD COLUMN day date;
      INSERT INTO public.tags (at, times) VALUES ('2026-12-30 09:00', '{2026-12-30 09:00}');
      CREATE VIEW public.tag_days AS SELECT id, day FROM public.tags;
    `);
    const [view, zone, ...more] = warnings();
    assert.match(view ?? '', /^unobase: warning: public\.tag_days \(public\.tags\): .*WITH \(security_invoker = true\).*security_invoker = false.*#views/);
    assert.match(zone ?? '', /^unobase: warning: public\.tags\.at, public\.tags\.times: timestamp forgets the time zone: .*timestamptz.*the time zone its values are in.*dates\.md/);
    assert.deepEqual(more, []);
    // As docs/database/dates.md says.
    migration(shop, 'V5__tags_time_zone.sql', "SET LOCAL TimeZone = 'Pacific/Auckland';\nALTER TABLE public.tags ALTER COLUMN at TYPE timestamptz, ALTER COLUMN times TYPE timestamptz[];\nALTER VIEW public.tag_days SET (security_invoker = true);\n");
    assert.deepEqual(warnings(), []);
    const psql = ['compose', 'exec', '-T', 'postgres', 'psql', '-Atc'];
    const read = succeeds(shop, [...psql, "SELECT at = '2026-12-29T20:00Z' AND times = '{2026-12-29T20:00Z}' FROM public.tags WHERE at IS NOT NULL"]);
    assert.equal(read.trim(), 't');
  });

  test('migrate goes on, and says which functions are still there without a file, still open to visitors, or never called', () => {
    const write = (name: string, file: string, comment: string) =>
      writeFileSync(join(shop, 'db', 'functions', file), `CREATE OR REPLACE FUNCTION ${name} RETURNS text LANGUAGE sql AS $$ SELECT 'hello' $$;\n${comment}`);
    write('fn.hello()', 'R__2_010_hello.sql', '');
    write('ub.job_old(payload jsonb)', 'R__2_020_job_old.sql', '');
    write('fn.list()', 'R__2_030_list.sql', "COMMENT ON FUNCTION fn.list() IS '@public';\n");
    assert.doesNotMatch(succeeds(shop, ['migrate']), /unobase: warning/);

    for (const file of ['R__2_010_hello.sql', 'R__2_020_job_old.sql']) rmSync(join(shop, 'db', 'functions', file));
    write('fn.list()', 'R__2_030_list.sql', '');
    write('public.auth_email()', 'R__2_040_auth_email.sql', '');
    const warnings = succeeds(shop, ['migrate']).split('\n').filter((line) => line.startsWith('unobase: warning: '));
    assert.equal(warnings.length, 4, warnings.join('\n'));
    for (const said of [
      /fn\.hello: no SQL file creates this function anymore, still exposed at \/api\/rpc: drop it in a migration/,
      /ub\.job_old: no SQL file creates this function anymore, still in the database: drop it/,
      /fn\.list: visitors can still call it: .*write the comment again without it/,
      /public\.auth_email/,
    ]) {
      assert.equal(warnings.filter((line) => said.test(line)).length, 1, `${said}\n${warnings.join('\n')}`);
    }
    for (const file of ['R__2_030_list.sql', 'R__2_040_auth_email.sql']) rmSync(join(shop, 'db', 'functions', file));
  });

  test('a mistake in the SQL stays the last thing said', () => {
    migration(shop, 'V6__mistake.sql', 'ALTER TABLE public.nots ADD COLUMN x int;\n');
    const { code, output } = unobase(shop, ['migrate']);
    assert.equal(code, 1);
    assert.match(output, /relation "public\.nots" does not exist/);
    assert.match(output, /unobase: flyway migrate failed/);
    rmSync(join(shop, 'db', 'migrations', 'V6__mistake.sql'));
  });

  test("the database's password changed after its first start: put it back, or start over", () => {
    const local = readFileSync(join(shop, 'unobase-local.yaml'), 'utf8');
    edit(shop, 'unobase-local.yaml', (text) => text.replace(/migration-password: \S+/, 'migration-password: another'));
    const said = refusal(shop, ['migrate']);
    assert.match(said, /unobase-local\.yaml/);
    assert.match(said, /unobase db-reset, then unobase up/);
    writeFileSync(join(shop, 'unobase-local.yaml'), local);
  });

  test("migrate's environment is UB_ENV's: --env, and what else a command doesn't have, is refused", () => {
    assert.match(refusal(shop, ['migrate', '--env', 'staging']), /unobase migrate has no --env.*UB_ENV=staging/);
    assert.match(refusal(shop, ['up', '--check']), /unobase up has no --check/);
    assert.match(refusal(shop, ['down', 'postgres']), /unobase down takes no argument: postgres/);
    const name = refusal(shop, ['migrate'], { UB_ENV: 'Staging' });
    assert.match(name, /UB_ENV=Staging.*lowercase/);
  });

  test('db-reset: the uploaded files go with the database; then migrate says to run up', async () => {
    const file = join(shop, 'data', 'storage', 'public', 'picture');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'x');
    assert.match(succeeds(shop, ['db-reset']), /unobase up/);
    assert.ok(!existsSync(join(shop, 'data', 'storage')));
    assert.equal(docker('volume', 'ls', '-q', '--filter', `name=${SHOP}`), '');
    const gone = /No database answers at localhost:\d+ .*unobase up/;
    assert.match(refusal(shop, ['migrate']), gone);
    // Docker Desktop may still take the connection for a moment, and close it.
    const closing = spawn(process.execPath, ['-e', `require('net').createServer((s) => s.destroy()).listen(${block(shop) + 2}, () => console.log())`]);
    try {
      await once(closing.stdout, 'data');
      assert.match(refusal(shop, ['migrate']), gone);
    } finally {
      closing.kill();
    }
    // Files kept outside its data/ folder are never deleted.
    const mine = join(root, 'my-files');
    mkdirSync(mine);
    edit(shop, 'unobase.yaml', (text) => text.replace('path: data/storage', 'path: ../../my-files'));
    assert.ok(succeeds(shop, ['db-reset']).includes(mine));
    assert.ok(existsSync(mine));
  });

  /**
   * A project ready to deploy: its addresses its own. Flyway in its image where a container reaches the machine's
   * localhost (Linux, CI); elsewhere its command line, as init writes it.
   */
  const deployed = (path: string): string => {
    const folder = project(path, DEPLOYED);
    edit(folder, 'unobase.yaml', (text) => text.replaceAll('.example.com', '.unobase.test'));
    if (process.platform === 'linux') edit(folder, 'unobase.yaml', (text) => text.replace('runner: download', 'runner: docker'));
    return folder;
  };
  const NAME = DEPLOYED.replaceAll('-', '_').toUpperCase();
  const production = (more: NodeJS.ProcessEnv = {}) => ({
    UB_ENV: 'production',
    [`${NAME}_DB_APP_PASSWORD`]: 'app-secret',
    [`${NAME}_DB_MIGRATION_PASSWORD`]: 'owner-secret',
    ...more,
  });

  test("--env chooses the settings read, not the file written; the owner's account in none; who starts with which variable", () => {
    const folder = deployed('deployed');
    const read = (...path: string[]) => readFileSync(join(folder, '..', ...path), 'utf8');
    succeeds(folder, ['backend-config']);
    const local = read('config.yaml');
    succeeds(folder, ['backend-config', '--env', 'production']);
    const production = read('build', 'config.yaml');
    assert.match(local, /url: http:\/\/localhost:/);
    assert.match(production, new RegExp(`url: https://${DEPLOYED}\\.unobase\\.test`));
    // The owner isn't bound by row-level security: the backend never needs its password, here neither.
    for (const text of [local, production]) assert.doesNotMatch(text, /migration/i);
    const said = succeeds(folder, ['config', '--env', 'production']);
    const list = (what: string) => new RegExp(`^${what}.* with: UB_ENV=production, (.*)\\.$`, 'm').exec(said)?.[1];
    assert.equal(list('Its backend starts'), `PORT (default 3000), ${NAME}_DB_APP_PASSWORD, ${NAME}_AUTH_SECRET`);
    assert.equal(list('unobase migrate runs'), `${NAME}_DB_APP_PASSWORD, ${NAME}_DB_MIGRATION_PASSWORD`);

    // Its pages elsewhere: a frontend, and the backend of one more address.
    edit(folder, 'unobase.yaml', (text) => text.replace('type: fullstack', 'type: backend').replace('apps:\n', `apps:\n  site: { type: frontend, url: https://www.${DEPLOYED}.unobase.test, config-dir: ../frontend/public }\n`));
    for (const [environment, url] of [['local', /^http:\/\/localhost:/], ['production', /^https:/]] as const) {
      succeeds(folder, ['frontend-config', '--env', environment]);
      assert.match(JSON.parse(read('frontend', 'public', 'config.json')).backendUrl, url);
    }
  });

  test("a deployment still with init's example.com addresses: refused, each named; this machine isn't concerned", () => {
    const folder = project('examples', DEPLOYED);
    for (const command of ['config', 'backend-config']) {
      const said = refusal(folder, [command, '--env', 'production']);
      for (const key of ['apps.web.url', 'db.host']) assert.match(said, new RegExp(`${key}: \\S*example\\.com`), command);
      succeeds(folder, [command]);
    }
    assert.match(refusal(folder, ['migrate'], production()), /db\.host: db\.example\.com/);
  });

  test("migrate on another server: what is wrong in a line, not Flyway's thirty; its own authority with NODE_EXTRA_CA_CERTS", () => {
    const id = DEPLOYED.replaceAll('-', '_');
    const server = (name: string, image: string): string => {
      docker('run', '-d', '--name', name, '-e', 'POSTGRES_PASSWORD=super', '-p', '5432', image);
      const psql = (...args: string[]) => spawnSync('docker', ['exec', name, 'psql', '-h', 'localhost', '-U', 'postgres', ...args], { encoding: 'utf8' });
      for (let i = 0; i < 60 && psql('-c', 'SELECT 1').status !== 0; i++) spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 500)']);
      const made = psql('-c', `CREATE ROLE ${id}_owner LOGIN CREATEROLE PASSWORD 'owner-secret'`, '-c', `CREATE DATABASE ${id} OWNER ${id}_owner`);
      assert.equal(made.status, 0, made.stderr);
      return /:(\d+)$/m.exec(docker('port', name, '5432'))![1]!;
    };
    const folder = deployed('remote');
    migration(folder, 'V1__notes.sql', "CREATE TABLE public.notes (text text);\nCOMMENT ON TABLE public.notes IS 'Of ${name}';\n");
    const written = readFileSync(join(folder, 'unobase.yaml'), 'utf8');
    const at = (port: string, change = (text: string) => text) =>
      writeFileSync(join(folder, 'unobase.yaml'), change(written.replace('host: db.unobase.test', 'host: localhost').replace('port: 5432', `port: ${port}`)));
    const says = (expected: RegExp, env = production()) => {
      const { code, output } = unobase(folder, ['migrate'], env);
      assert.equal(code, 1, output);
      assert.match(output, expected);
      assert.doesNotMatch(output, /SQL State|Caused by|unobase up/);
    };

    const port = server(DEPLOYED, 'postgres:19');
    const authority = join(root, 'authority.pem');
    writeFileSync(authority, ownAuthority(DEPLOYED, ['localhost']));
    const trusted = production({ NODE_EXTRA_CA_CERTS: authority });
    at(port); // As init writes it: ssl: verify-full.
    says(/certificate.*NODE_EXTRA_CA_CERTS.*docs\/deploy\/hosted-postgres\.md/s);
    at(port, (text) => text.replace(`migration-user: ${id}_owner`, 'migration-user: someone'));
    says(/refuses.*"someone".*db\.migration-user.*unobase\.yaml/s, trusted);
    at(port, (text) => text.replace(`  name: ${id}`, '  name: nothere'));
    says(/refuses.*database "nothere" does not exist.*db\.name/s, trusted);
    at('9');
    says(/No database answers at \S+:9 .*db\.host.*db\.port/s, trusted);
    at(port);
    const psql = (sql: string) => docker('exec', DEPLOYED, 'psql', '-h', 'localhost', '-U', 'postgres', '-d', id, '-Atc', sql);
    // What the database already had: not a reason to refuse it.
    psql('CREATE TABLE public.before_unobase ()');
    const output = succeeds(folder, ['migrate'], trusted);
    assert.match(output, /Migrating schema "public" to version "1 - notes"/);
    assert.doesNotMatch(output, /tested on/);
    assert.equal(psql("SELECT obj_description('public.notes'::regclass)"), 'Of ${name}');
    assert.equal(psql("SELECT count(*) FROM pg_tables WHERE schemaname || '.' || tablename IN ('public.before_unobase', 'public.flyway_schema_history', 'ub.flyway_schema_history')"), '3');

    // Another environment on it: its seeds, after those of every environment; production's had none.
    for (const environment of ['shared', 'local', 'staging']) {
      writeFileSync(join(folder, 'db', 'seeds', environment, `R__4_010_${environment}.sql`), `INSERT INTO public.notes VALUES ('${environment}');\n`);
    }
    succeeds(folder, ['migrate'], trusted);
    assert.equal(psql('SELECT count(*) FROM public.notes'), '0');
    // An encrypted connection, whoever the server is: no authority to give.
    at(port, (text) => text.replace('ssl: verify-full', 'ssl: require'));
    succeeds(folder, ['migrate'], production({ UB_ENV: 'staging' }));
    assert.equal(psql("SELECT string_agg(text, ' ' ORDER BY text) FROM public.notes"), 'shared staging');
    says(/UB_ENV=qa: no unobase\/db\/seeds\/qa\/ folder/, production({ UB_ENV: 'qa' }));
    says(new RegExp(`db\\.migration-password: \\$\\{${NAME}_DB_MIGRATION_PASSWORD\\} is not set`), production({ [`${NAME}_DB_MIGRATION_PASSWORD`]: '' }));

    // An older PostgreSQL: it may work, but nothing checks it.
    at(server(`${DEPLOYED}-older`, 'postgres:18-alpine'), (text) => text.replace('ssl: verify-full', 'ssl: disable'));
    assert.match(unobase(folder, ['migrate'], production()).output, /warning: PostgreSQL 18\.\d+.*tested on 19/);
  });

  test("Docker isn't running: to start it", () => {
    for (const command of ['up', 'down', 'db-reset']) {
      const said = refusal(shop, [command], { DOCKER_HOST: 'tcp://127.0.0.1:9' });
      assert.match(said, /^unobase: Docker isn't running/, command);
      assert.ok(!said.includes('--project-directory'), said);
    }
  });
});
