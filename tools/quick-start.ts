/**
 * Types the quick start of README.md, then docs/get-started/first-table.md, as a new builder does: in an empty folder, word
 * for word, with this system's shell (PowerShell on Windows, sh elsewhere), then opens the pages in a browser. Then
 * docs/get-started/frontend-and-backend-apart.md, the same way. CI runs it with the packages as they are published (the
 * standalone-project job), so what the pages say works.
 *
 *   node tools/quick-start.ts <a new folder>      # Docker running; npm_config_registry: where the packages are
 *
 * A code block whose first line is a file's path, in a comment, is that file, or the lines to change in a YAML file that
 * is there already; a bash block, commands, one per line. The projects' data is deleted at the end; their folders stay,
 * my-app and apart, with the logs.
 */
import assert from 'node:assert/strict';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { type Browser, chromium, type Page } from '@playwright/test';
import { parse, parseDocument } from 'yaml';

const REPO = resolve(import.meta.dirname, '..');
const root = resolve(process.argv[2] ?? assert.fail('Usage: node tools/quick-start.ts <a new folder>'));
assert.ok(!existsSync(root), `${root} exists already`);
const windows = process.platform === 'win32';
const shell = windows ? 'powershell.exe' : '/bin/sh';

/** The project being typed: its files' paths are from there. */
let project = root;
let cwd = root;
let servers: ChildProcess[] = [];
const logs: string[] = [];
// A builder's Git knows who they are: the starter commits.
const env = { ...process.env, GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@myapp.test', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@myapp.test' };

/** One command, as typed; a server (the backend, the dev server) stays, its output in a file. */
function type(command: string): void {
  const cd = /^cd (\S+)$/.exec(command);
  if (cd) {
    cwd = resolve(cwd, cd[1]!);
    assert.ok(existsSync(cwd), `${command}: no such folder`);
    return;
  }
  console.log(`\n${relative(dirname(root), cwd)}> ${command}`);
  if (/ --watch |^npm (run dev|start)$/.test(command)) {
    logs.push(join(root, `server-${logs.length + 1}.log`));
    const log = openSync(logs.at(-1)!, 'w');
    servers.push(spawn(command, { cwd, env, shell, stdio: ['ignore', log, log], detached: !windows }));
    return;
  }
  const { status } = spawnSync(command, { cwd, env, shell, stdio: ['ignore', 'inherit', 'inherit'] });
  assert.equal(status, 0, `${command}: exit code ${status}`);
}

/** Ctrl+C in the servers' terminals. */
function stop(): void {
  for (const { pid } of servers) {
    // With what it started: the shell isn't the server.
    if (windows) spawnSync('taskkill', ['/pid', String(pid), '/t', '/f']);
    else process.kill(-pid!);
  }
  servers = [];
}

/** The project's services stopped, and their data deleted: the next project has the same ports. */
function reset(): void {
  stop();
  if (existsSync(join(project, 'unobase', 'unobase.yaml'))) spawnSync('npx unobase db-reset', { cwd: join(project, 'unobase'), shell, stdio: 'ignore' });
}

/** The lines of a YAML block, in the file, key by key, as a builder changes them. */
function change(file: string, lines: string): void {
  const doc = parseDocument(readFileSync(file, 'utf8'));
  const merge = (value: unknown, path: string[]): void => {
    if (typeof value !== 'object' || value === null) return doc.setIn(path, value);
    for (const [key, child] of Object.entries(value)) merge(child, [...path, key]);
  };
  merge(parse(lines), []);
  writeFileSync(file, doc.toString());
}

/** The blocks of a page, in order, from the heading `from` to the heading `to` (or its end). */
function follow(file: string, from: string, to?: string): void {
  const page = readFileSync(join(REPO, file), 'utf8').replaceAll('\r\n', '\n');
  const start = page.indexOf(`\n${from}\n`);
  const end = to ? page.indexOf(`\n${to}\n`) : page.length;
  assert.ok(start >= 0 && end > start, `${file}: from "${from}" to "${to ?? 'its end'}"`);
  for (const [, language, code] of page.slice(start, end).matchAll(/^```(\w+)\n([^]*?)^```/gm)) {
    const path = /^(?:\/\/|--|#) (\S*[./]\S+)\n/.exec(code!)?.[1];
    if (language === 'text') continue; // to look at
    if (language !== 'bash') {
      assert.ok(path, `${file}: a ${language} block that doesn't start with its file's path:\n${code}`);
      // `unobase new` made the SQL files: the page names them right.
      const written = join(project, path);
      if (path.endsWith('.sql')) assert.ok(existsSync(written), `${path}: not what unobase new made`);
      mkdirSync(dirname(written), { recursive: true });
      if (language === 'yaml' && existsSync(written)) change(written, code!);
      else writeFileSync(written, code!);
      continue;
    }
    for (const line of code!.split('\n')) {
      const command = line.replace(/\s+#.*$/, '').trim();
      if (command.includes('unobase frontend-config')) uncommentConfigDir();
      if (command) type(command);
    }
  }
}

/** The one change the pages ask for in a file, in words. */
function uncommentConfigDir(): void {
  const file = join(project, 'unobase', 'unobase.yaml');
  const text = readFileSync(file, 'utf8');
  const changed = text.replace('  # config-dir: ../frontend/public ', '  config-dir: ../frontend/public ');
  assert.notEqual(changed, text, 'unobase.yaml: no "# config-dir: ../frontend/public" to uncomment');
  writeFileSync(file, changed);
}

/** The page shows `text`, in a browser that has never opened it; `before`: what its user does first. */
async function shows(browser: Browser, text: string, path = '/', before?: (page: Page) => Promise<void>): Promise<void> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const said: string[] = [];
  page.on('console', (message) => void said.push(message.text()));
  page.on('pageerror', (error) => void said.push(error.message));
  try {
    // The dev server is starting, or reading what has just changed.
    for (let attempt = 1; ; attempt++) {
      try {
        await page.goto(`http://localhost:10100${path}`);
        await before?.(page);
        await page.getByText(text).first().waitFor({ timeout: 5000 });
        break;
      } catch (error) {
        if (attempt === 5) throw new Error(`the page doesn't show "${text}":\n${said.join('\n')}`, { cause: error });
        await new Promise((next) => setTimeout(next, 1000));
      }
    }
    console.log(`\nThe page shows "${text}"`);
  } finally {
    await context.close();
  }
}

/** What the server sends has `text`, before any JavaScript. */
async function sends(text: string): Promise<void> {
  const html = await (await fetch('http://localhost:10100')).text();
  assert.ok(html.includes(text), `the server doesn't send "${text}"`);
}

mkdirSync(root, { recursive: true });
let browser: Browser | undefined;
try {
  browser = await chromium.launch();

  // One app: the starter makes its folder, then its files are from there.
  project = join(root, 'my-app');
  follow('README.md', '## Quick start', '### 6. One folder to deploy');
  await shows(browser, 'Hello Ada');
  await sends('Hello Ada');
  follow('docs/get-started/first-table.md', '## The table', '## In the database');
  await shows(browser, 'My first note', '/notes', async (page) => {
    await page.getByLabel('Email').fill('me@example.com');
    await page.getByLabel('Password').fill('a-long-password');
    // Again after a failed try: the account is there.
    await page.getByRole('button', { name: 'Make an account' }).click();
    await page.getByRole('heading', { name: 'My notes' }).or(page.getByRole('alert')).waitFor({ timeout: 5000 });
    if (await page.getByRole('alert').isVisible()) await page.getByRole('button', { name: 'Log in' }).click();
    await page.getByLabel('A new note').fill('My first note');
    await page.getByRole('button', { name: 'Add' }).click();
  });
  follow('docs/get-started/first-table.md', '## In the database', '## Next');
  stop();
  follow('README.md', '### 6. One folder to deploy', '### Your own stack');
  await shows(browser, 'Hello Ada');
  await sends('Hello Ada');
  await shows(browser, 'Log in', '/notes');
  reset();

  // Apart: what most start with, whose package.json says commonjs.
  project = cwd = join(root, 'apart');
  mkdirSync(project);
  type('npm init -y');
  follow('README.md', '### 2. Its Unobase folder', '### 4. The API and the server');
  follow('docs/get-started/frontend-and-backend-apart.md', '## The backend', '## Your first table');
  await shows(browser, 'Hello Ada');
  // Again, elsewhere: the account is there now.
  await shows(browser, 'Hello Ada');
  cwd = project;
  follow('docs/get-started/backend.md', '### Its types, checked', '## Endpoints');
  follow('docs/get-started/first-table.md', '## The table', '## The pages');
  follow('docs/get-started/frontend-and-backend-apart.md', '## Your first table', '## Deploying them');
  await shows(browser, 'My first note');
  console.log('\nThe quick start, the first table, and the frontend and the backend apart work as written.');
} catch (error) {
  for (const log of logs) console.error(`\n${log}:\n${readFileSync(log, 'utf8')}`);
  throw error;
} finally {
  await browser?.close();
  reset();
}
