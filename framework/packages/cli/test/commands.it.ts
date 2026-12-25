/**
 * The unobase command on a builder's projects, with Docker (docs/get-started/cli.md, "Running a project"): up, migrate and
 * db-reset, and what they say when something is wrong. The migrations run in Flyway's image: nothing to download.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';

const MAIN = resolve(import.meta.dirname, '../src/main.ts');
/** On a developer's machine, no project of theirs has this name. */
const SHOP = `ub-it-shop-${process.pid}`;
const MARKET = `ub-it-market-${process.pid}`;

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

  before(() => {
    root = mkdtempSync(join(tmpdir(), 'unobase-commands-'));
    shop = project('shop', SHOP);
    migration(shop, 'V1__create_notes.sql', "CREATE TABLE public.notes (text text);\nINSERT INTO public.notes VALUES ('mine');\n");
  });

  after(() => {
    for (const name of [SHOP, MARKET]) docker('compose', '-p', name, 'down', '-v');
    docker('volume', 'rm', `${SHOP}_postgres-data`, `${MARKET}_postgres-data`);
    rmSync(root, { recursive: true, force: true });
  });

  test("up: this machine's database, whatever UB_ENV says; it names it, and ends with where everything is", () => {
    const output = succeeds(shop, ['up'], { UB_ENV: 'staging' });
    const port = block(shop);
    assert.match(output, new RegExp(`Migrating local: ${SHOP.replaceAll('-', '_')} at localhost:${port + 2}$`, 'm'));
    const end = output.slice(output.lastIndexOf('Running'));
    assert.match(end, new RegExp(`localhost:${port + 2}/${SHOP.replaceAll('-', '_')}`));
    assert.match(end, new RegExp(`http://localhost:${port + 5}`));
    assert.match(end, new RegExp(`http://localhost:${port + 4}`));
    assert.equal(query(shop, SHOP, 'SELECT text FROM public.notes'), 'mine');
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

  test('a mistake in the SQL stays the last thing said', () => {
    migration(shop, 'V4__mistake.sql', 'ALTER TABLE public.nots ADD COLUMN x int;\n');
    const { code, output } = unobase(shop, ['migrate']);
    assert.equal(code, 1);
    assert.match(output, /relation "public\.nots" does not exist/);
    assert.match(output, /unobase: flyway migrate failed/);
    rmSync(join(shop, 'db', 'migrations', 'V4__mistake.sql'));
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

  test("Docker isn't running: to start it", () => {
    for (const command of ['up', 'down', 'db-reset']) {
      const said = refusal(shop, [command], { DOCKER_HOST: 'tcp://127.0.0.1:9' });
      assert.match(said, /^unobase: Docker isn't running/, command);
      assert.ok(!said.includes('--project-directory'), said);
    }
  });
});
