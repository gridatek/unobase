/**
 * Deploys the project of docs/get-started/frontend-and-backend-apart.md as the guides of docs/deploy say: their files, then the commands of their GitHub
 * workflow, in a fresh clone, their backup and its restore; then opens the page in a browser. CI runs it after
 * tools/quick-start.ts (the standalone-project job), so what the guides say works.
 *
 *   node tools/deploy-guide.ts <the project's folder> <a new folder>      # Docker running
 *
 * Stand-ins for the hosts: PostgreSQL in a container, with a certificate authority of its own, for the hosted database;
 * this machine's Docker for the registry and the VM; Wrangler's local server for Cloudflare. A block whose first line is
 * a file's path, in a comment, is that file. Nothing is left in Docker; the new folder stays, with the logs.
 */
import assert from 'node:assert/strict';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';

import { chromium } from '@playwright/test';
import { parse, parseDocument } from 'yaml';

import { ownAuthority } from '../framework/packages/testing/src/tls.ts';

const REPO = resolve(import.meta.dirname, '..');
const [from, to] = process.argv.slice(2).map((folder) => resolve(folder));
assert.ok(from && to, 'Usage: node tools/deploy-guide.ts <the project\'s folder> <a new folder>');
assert.ok(!existsSync(to), `${to} exists already`);

const NAME = 'unobase-deploy-guide';
const APP = 'app.myapp.test';
const DATABASE = 'database.myapp.test';
const [app, clone, vm, bin] = ['app', 'clone', 'vm', 'bin'].map((name) => join(to, name)) as [string, string, string, string];
const slash = (path: string) => path.replaceAll('\\', '/');

/** The guides' made-up names, as they are here. */
const here = (text: string) =>
  text
    .replaceAll('app.example.com', APP)
    .replaceAll('api.example.com', 'api.myapp.test')
    .replaceAll('example.com', 'myapp.test')
    .replaceAll('<account id>', 'account')
    .replaceAll('ghcr.io/<owner>/<repository>-backend', `ghcr.io/${NAME}/myapp-backend`)
    .replaceAll('/opt/myapp', slash(vm))
    .replaceAll('--wait-timeout 90', '--wait-timeout 30');

interface Block {
  language: string;
  /** Its first line's comment, a file's path, and what follows it (`, after its WORKDIR`). */
  path: string | undefined;
  where: string;
  text: string;
}

function blocks(file: string): Block[] {
  const page = readFileSync(join(REPO, 'docs/deploy', file), 'utf8').replaceAll('\r\n', '\n');
  return [...page.matchAll(/^( *)```(\w+)\n([^]*?)^\1```/gm)].map(([, indent, language, code]) => {
    const text = here(code!.replaceAll(new RegExp(`^${indent}`, 'gm'), ''));
    const [first, path, where] = /^(?:\/\/|#) ([\w.:/-]*[./][\w./-]+?)(?:, (.*))?\n/.exec(text) ?? [''];
    return { language: language!, path, where: where ?? '', text: text.slice(first.length) };
  });
}
const database = blocks('hosted-postgres.md');
const backend = blocks('backend-oracle-cloud.md');
const frontend = blocks('frontend-cloudflare.md');
const all = [...database, ...backend, ...frontend];

const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

/** What runs here, in place of the guides' machines: the commands' variables. */
const variables: Record<string, string> = {
  MYAPP_DB_MIGRATION_PASSWORD: 'owner-secret',
  MYAPP_DB_APP_PASSWORD: 'app-secret',
  MYAPP_AUTH_SECRET: 'a-secret-of-the-deploy-guide-0123456789',
  MYAPP_S3_ACCESS_KEY: 'x',
  MYAPP_S3_SECRET_KEY: 'x',
  MYAPP_SMTP_USERNAME: 'x',
  MYAPP_SMTP_PASSWORD: 'x',
};
const secrets: Record<string, string> = { ...variables, GITHUB_TOKEN: 'x', VM_HOST: 'x', VM_SSH_KEY: 'x', VM_KNOWN_HOSTS: 'x', CLOUDFLARE_API_TOKEN: '', CLOUDFLARE_ACCOUNT_ID: '' };
/** The database's address: this machine's port, by a name each side reaches. */
const address: Record<string, string> = { DATABASE_HOST: 'localhost', DATABASE_PORT: '' };

function run(script: string, cwd: string, env: Record<string, string> = {}): { status: number | null; output: string } {
  const { status, stdout, stderr } = spawnSync('bash', ['-e', '-c', script], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      ...address,
      PATH: `${bin}${process.platform === 'win32' ? ';' : ':'}${process.env['PATH']}`,
      GITHUB_REPOSITORY: `${NAME}/myapp`,
      GITHUB_SHA: 'first',
      WRANGLER_SEND_METRICS: 'false',
      npm_config_replace_registry_host: 'always', // The lock names the registry as the image's build reaches it.
      MSYS_NO_PATHCONV: '1', // Git Bash on Windows: a container's paths aren't this machine's.
      ...env,
    },
  });
  const output = stdout + stderr;
  appendFileSync(join(to!, 'deploy.log'), `\n> ${script}\n${output}`);
  return { status, output };
}

function succeeds(script: string, cwd: string, env: Record<string, string> = {}): string {
  const { status, output } = run(script, cwd, env);
  assert.equal(status, 0, `${script}\n${output}`);
  return output;
}

const docker = (...args: string[]) => {
  const { status, stdout, stderr } = spawnSync('docker', args, { encoding: 'utf8' });
  assert.equal(status, 0, `docker ${args.join(' ')}\n${stderr}`);
  return stdout.trim();
};

interface Step {
  name?: string;
  run?: string;
  env?: Record<string, string>;
  'working-directory'?: string;
}
let workflow: { jobs: Record<string, { steps: Step[] }> };

/** A job of the workflow, step by step; its `${{ … }}` filled in. */
function job(name: string, step: (script: string, cwd: string, env: Record<string, string>) => unknown = succeeds): void {
  for (const { name: what, run: script, env = {}, 'working-directory': folder = '.' } of workflow.jobs[name]!.steps) {
    if (!script) continue;
    console.log(`${name}: ${what ?? script}`);
    const filled = (text: string) =>
      text.replaceAll(/\$\{\{ ([\w.]+) \}\}/g, (_, expression: string) => {
        if (expression === 'github.workspace') return slash(clone);
        if (expression === 'github.actor') return 'someone';
        const secret = secrets[/^secrets\.(\w+)$/.exec(expression)?.[1] ?? ''];
        assert.ok(secret !== undefined, `${expression}: no such secret in the guides`);
        return secret;
      });
    step(filled(script).replaceAll('wrangler deploy', 'wrangler deploy --dry-run'), join(clone, folder), {
      // A server's keys are written in the runner's home, never in this machine's.
      ...(script.includes('~/.ssh') ? { HOME: slash(join(to!, 'home')), DOCKER_CONFIG: slash(join(homedir(), '.docker')) } : {}),
      ...Object.fromEntries(Object.entries(env).map(([key, value]) => [key, filled(String(value))])),
    });
  }
}

/** An empty server at a provider with its own authority: PostgreSQL 19, an owner that isn't a superuser. */
async function hostedDatabase(name: string): Promise<{ port: string; authority: string }> {
  docker('run', '-d', '--name', name, '-e', 'POSTGRES_PASSWORD=super', '-p', '5432', 'postgres:19');
  const psql = (...args: string[]) => spawnSync('docker', ['exec', name, 'psql', '-h', 'localhost', '-U', 'postgres', ...args]).status;
  for (let i = 0; psql('-c', 'SELECT 1') !== 0; i++) {
    assert.ok(i < 60, `${name} doesn't answer`);
    await new Promise((next) => setTimeout(next, 500));
  }
  const owner = `CREATE ROLE neondb_owner LOGIN CREATEROLE PASSWORD '${variables['MYAPP_DB_MIGRATION_PASSWORD']}'`;
  assert.equal(psql('-c', owner, '-c', 'CREATE DATABASE myapp OWNER neondb_owner'), 0);
  return { port: /:(\d+)$/m.exec(docker('port', name, '5432'))![1]!, authority: ownAuthority(name, ['localhost', DATABASE]) };
}

/** `unobase.yaml` with the guides' blocks for it, key by key, as a builder writes them in theirs. */
function settings(): void {
  const file = join(app, 'unobase', 'unobase.yaml');
  const doc = parseDocument(readFileSync(file, 'utf8'));
  const merge = (value: unknown, path: string[]): void => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return doc.setIn(path, value);
    for (const [key, child] of Object.entries(value)) merge(child, [...path, key]);
  };
  for (const block of all) if (block.path === 'unobase/unobase.yaml') merge(parse(block.text), []);
  merge({ db: { host: '${DATABASE_HOST}', port: '${DATABASE_PORT}' } }, []);
  writeFileSync(file, doc.toString());
}

/** The builder's repository: the project, with the guides' files. */
function repository(authority: string): void {
  cpSync(from!, app, { recursive: true, filter: (path) => !['node_modules', 'data', 'dist'].includes(basename(path)) });
  // Its registry, as the image's build reaches it (CI's is registry.local already).
  const lock = join(app, 'package-lock.json');
  writeFileSync(lock, readFileSync(lock, 'utf8').replaceAll('http://localhost:4873', 'http://registry.local:4873'));
  settings();
  const files = all.filter(({ path }) => path && !path.startsWith(slash(vm)) && !path.startsWith('.github') && !path.endsWith('unobase.yaml'));
  for (const { path, text } of files.filter(({ where }) => !where)) write(join(app, path!), text);
  for (const { path, where, text } of files.filter(({ where }) => where)) {
    const line = /^after its (\w+)$/.exec(where)?.[1] ?? assert.fail(`${path}: ${where}?`);
    const written = readFileSync(join(app, path!), 'utf8');
    const changed = written.replace(new RegExp(`^${line} .*\n`, 'm'), (found) => found + text);
    assert.notEqual(changed, written, `${path}: no ${line}`);
    writeFileSync(join(app, path!), changed);
  }
  write(join(app, 'unobase', 'database-authority.pem'), authority);
  const [step, ...jobs] = all.filter((block) => block.path === '.github/workflows/deploy.yml').map((block) => block);
  const under = jobs.find((block) => block.where.startsWith('under'))!;
  const text = step!.text.replace(/^( +)UB_ENV: production\n/m, (found) => found + under.text) + jobs.filter((block) => block !== under).map((block) => block.text).join('');
  write(join(app, '.github/workflows/deploy.yml'), text);
  workflow = parse(text);
  assert.deepEqual(Object.keys(workflow.jobs), ['migrate', 'backend', 'frontend']);
  for (const line of frontend.find((block) => block.language === 'bash')!.text.trim().split('\n').slice(1)) succeeds(line, join(app, 'frontend'));
  const git = 'git -c user.name=x -c user.email=x@myapp.test -c core.autocrlf=false';
  succeeds(`git init -q && ${git} add -A && ${git} commit -qm app && git clone -q . ${slash(clone)}`, app);
}

/** The VM's folder, and the commands of the hosts: what needs an account does nothing, `ssh` runs here. */
function machine(): void {
  for (const { path, text } of all) if (path?.startsWith(slash(vm))) write(path, text);
  const file = join(vm, 'backend.env');
  // Its secrets, one by one: the guide's list is all the backend needs.
  const env = readFileSync(file, 'utf8').replaceAll(/^(MYAPP_\w+)=\.\.\.$/gm, (_, name: string) => `${name}=${variables[name] ?? assert.fail(name)}`);
  writeFileSync(file, `${env}DATABASE_HOST=${DATABASE}\nDATABASE_PORT=${address['DATABASE_PORT']}\n`);
  write(join(vm, '.env'), 'TUNNEL_TOKEN=x\n');
  write(join(vm, 'compose.override.yaml'), `name: ${NAME}\nservices:\n  backend:\n    ports: ["3110:3000"]\n    extra_hosts: ["${DATABASE}:host-gateway"]\n`);
  const real = succeeds('command -v docker', to!).trim();
  const script = (name: string, text: string) => writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${text}\n`, { mode: 0o755 });
  mkdirSync(bin);
  mkdirSync(join(to!, 'home'));
  script('ssh', 'exec bash -c "${@: -1}"');
  script('docker', `case "$1 $2" in
  login*|push*|"compose pull") exit 0 ;;
  build*) shift; exec "${real}" build --add-host registry.local:host-gateway "$@" ;;
  run*) shift; exec "${real}" run --add-host ${DATABASE}:host-gateway "$@" ;;
esac
exec "${real}" "$@"`);
}

/** Cloudflare, here: the Worker with the build's files, over HTTPS. */
async function cloudflare(): Promise<ChildProcess> {
  const log = openSync(join(to!, 'wrangler.log'), 'w');
  const args = 'wrangler dev --port 8787 --local-protocol https --var BACKEND:http://localhost:3110';
  const server = spawn(`npx ${args}`, { cwd: join(clone, 'frontend'), shell: true, stdio: ['ignore', log, log], detached: process.platform !== 'win32', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  return server;
}

/** The page at the app's address, in a browser that has never opened it: what it shows, and where it called. */
async function shows(text: string): Promise<void> {
  const browser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${APP} 127.0.0.1:8787`] });
  try {
    const page = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
    const said: string[] = [];
    const called = new Set<string>();
    page.on('console', (message) => void said.push(message.text()));
    page.on('request', (request) => void called.add(new URL(request.url()).origin));
    for (let attempt = 1; ; attempt++) {
      try {
        await page.goto(`https://${APP}/`);
        await page.getByText(text).first().waitFor({ timeout: 5000 });
        break;
      } catch (error) {
        if (attempt === 8) throw new Error(`the page doesn't show "${text}":\n${said.join('\n')}`, { cause: error });
        await new Promise((next) => setTimeout(next, 1000));
      }
    }
    assert.deepEqual([...called], [`https://${APP}`], 'one address for the pages and the API');
    // An address of the frontend's own, a page's: index.html.
    assert.equal((await page.goto(`https://${APP}/reset-password`))?.status(), 200);
    // Asked from the page: the backend's own answers, and a config.json that isn't kept.
    assert.equal(await page.evaluate(() => fetch('/api/health').then((r) => r.text())), '{"status":"UP"}');
    assert.equal(await page.evaluate(() => fetch('/api/nothing').then((r) => r.status)), 404);
    assert.equal(await page.evaluate(() => fetch('/config.json').then((r) => r.headers.get('cache-control'))), 'no-store');
    // A link of an email, opened: the backend answers it, and sends the browser on to the page it names.
    await page.goto(`https://${APP}/api/auth/reset-password/expired?callbackURL=/reset-password`);
    assert.match(page.url(), new RegExp(`^https://${APP}/reset-password\\?error=`));
    console.log(`The page shows "${text}"`);
  } finally {
    await browser.close();
  }
}

const compose = (command: string) => `cd ${slash(vm)} && docker compose ${command}`;
const count = (name: string, table: string) => docker('exec', name, 'psql', '-U', 'postgres', '-d', 'myapp', '-Atc', `SELECT count(*) FROM ${table}`);

let worker: ChildProcess | undefined;
try {
  mkdirSync(to, { recursive: true });
  const first = await hostedDatabase(`${NAME}-1`);
  address['DATABASE_PORT'] = first.port;
  repository(first.authority);
  machine();

  job('migrate');
  job('backend');
  job('frontend');
  worker = await cloudflare();
  await shows('My first note');

  // The backend as the guide wants it: its own account, a folder it can write in, nothing of the owner's, nothing to warn of.
  assert.notEqual(succeeds(compose('exec -T backend id -u'), to).trim(), '0');
  succeeds(compose('exec -T backend touch unobase/data/storage/file'), to);
  const inside = succeeds(compose('exec -T backend sh -c "env; cat backend/config.yaml"'), to);
  assert.doesNotMatch(inside, /migration|owner-secret/i);
  assert.match(inside, new RegExp(`url: https://${APP}$`, 'm'));
  const log = succeeds(compose('logs backend'), to);
  assert.match(log, /environment = production/);
  assert.doesNotMatch(log, /warning/i);
  // Stopped by itself, not killed.
  succeeds(compose('stop backend'), to);
  assert.equal(docker('inspect', `${NAME}-backend-1`, '--format', '{{.State.ExitCode}}'), '0');

  // A backend that can't start fails the deploy, and its log says why.
  const file = join(vm, 'backend.env');
  const env = readFileSync(file, 'utf8');
  writeFileSync(file, env.replace(/^MYAPP_AUTH_SECRET=.*\n/m, ''));
  const restart = workflow!.jobs['backend']!.steps.at(-1)!.run!;
  const refused = run(restart, clone, { VM_HOST: 'x', VM_SSH_KEY: 'x', VM_KNOWN_HOSTS: 'x', HOME: slash(join(to, 'home')), DOCKER_CONFIG: slash(join(homedir(), '.docker')) });
  assert.notEqual(refused.status, 0, refused.output);
  assert.match(refused.output, /MYAPP_AUTH_SECRET/);
  console.log("A backend that can't start fails the deploy");

  // The backup, then its restore on another server.
  const [backup, migrate, restore, again] = database.filter((block) => block.language === 'bash').map((block) => block.text);
  const at = (port: string) => (text: string) =>
    text.replace('<password>', variables['MYAPP_DB_MIGRATION_PASSWORD']!).replace(/@<(new )?host>:5432/, `@${DATABASE}:${port}`);
  succeeds(at(first.port)(backup!), clone);
  const second = await hostedDatabase(`${NAME}-2`);
  address['DATABASE_PORT'] = second.port;
  write(join(clone, 'unobase', 'database-authority.pem'), second.authority);
  const migrating = { ...variables, NODE_EXTRA_CA_CERTS: slash(join(clone, 'unobase', 'database-authority.pem')) };
  succeeds(migrate!, clone, migrating);
  assert.doesNotMatch(succeeds(at(second.port)(restore!), clone), /error|warning/i);
  succeeds(again!, clone, migrating);
  for (const table of ['ub.users', 'public.notes']) assert.equal(count(`${NAME}-2`, table), count(`${NAME}-1`, table), table);
  // The app on it: its user logs in, with their note.
  writeFileSync(file, env.replace(/^DATABASE_PORT=.*$/m, `DATABASE_PORT=${second.port}`));
  job('backend');
  await shows('My first note');
  console.log(`\nThe guides work as written (${relative(process.cwd(), to)}/deploy.log).`);
} catch (error) {
  for (const log of ['deploy.log', 'wrangler.log']) {
    if (existsSync(join(to, log))) console.error(`\n${log}:\n${readFileSync(join(to, log), 'utf8').slice(-6000)}`);
  }
  throw error;
} finally {
  if (worker?.pid) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(worker.pid), '/t', '/f']);
    else process.kill(-worker.pid);
  }
  if (existsSync(join(vm, 'compose.yaml'))) run(compose('down -v'), to);
  spawnSync('docker', ['rm', '-f', '-v', `${NAME}-1`, `${NAME}-2`]);
  const images = spawnSync('docker', ['images', '-q', `ghcr.io/${NAME}/myapp-backend`], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  if (images.length) spawnSync('docker', ['rmi', '-f', ...new Set(images)]);
}
