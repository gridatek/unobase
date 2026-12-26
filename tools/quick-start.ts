/**
 * Types the quick start of README.md, then docs/get-started/first-table.md, as a new builder does: in an empty folder, word
 * for word, with this system's shell (PowerShell on Windows, sh elsewhere), then opens the page in a browser. CI runs it
 * with the packages as they are published (the standalone-project job), so what the pages say works.
 *
 *   node tools/quick-start.ts <a new folder>      # Docker running; npm_config_registry: where the packages are
 *
 * A code block whose first line is a file's path, in a comment, is that file; a bash block, commands, one per line.
 * Its project's data is deleted at the end; its folder stays, with the logs.
 */
import assert from 'node:assert/strict';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { type Browser, chromium } from '@playwright/test';

const REPO = resolve(import.meta.dirname, '..');
const root = resolve(process.argv[2] ?? assert.fail('Usage: node tools/quick-start.ts <a new folder>'));
assert.ok(!existsSync(root), `${root} exists already`);
const windows = process.platform === 'win32';
const shell = windows ? 'powershell.exe' : '/bin/sh';

let cwd = root;
const servers: ChildProcess[] = [];

/** One command, as typed; a server (the backend, the dev server) stays, its output in a file. */
function type(command: string): void {
  const cd = /^cd (\S+)$/.exec(command);
  if (cd) {
    cwd = resolve(cwd, cd[1]!);
    assert.ok(existsSync(cwd), `${command}: no such folder`);
    return;
  }
  console.log(`\n${relative(dirname(root), cwd)}> ${command}`);
  if (/ --watch |^npm run dev$/.test(command)) {
    const log = openSync(join(root, `server-${servers.length + 1}.log`), 'w');
    servers.push(spawn(command, { cwd, shell, stdio: ['ignore', log, log], detached: !windows }));
    return;
  }
  const { status } = spawnSync(command, { cwd, shell, stdio: ['ignore', 'inherit', 'inherit'] });
  assert.equal(status, 0, `${command}: exit code ${status}`);
}

/** The blocks of a page, in order, from the heading `from` to the heading `to` (or its end). */
function follow(file: string, from: string, to?: string): void {
  const page = readFileSync(join(REPO, file), 'utf8').replaceAll('\r\n', '\n');
  const start = page.indexOf(`\n${from}\n`);
  const end = to ? page.indexOf(`\n${to}\n`) : page.length;
  assert.ok(start >= 0 && end > start, `${file}: from "${from}" to "${to ?? 'its end'}"`);
  for (const [, language, code] of page.slice(start, end).matchAll(/^```(\w+)\n([^]*?)^```/gm)) {
    const path = /^(?:\/\/|--|#) (\S*[./]\S+)\n/.exec(code!)?.[1];
    if (language !== 'bash') {
      assert.ok(path, `${file}: a ${language} block that doesn't start with its file's path:\n${code}`);
      // `unobase new` made the SQL files: the page names them right.
      if (path.endsWith('.sql')) assert.ok(existsSync(join(root, path)), `${path}: not what unobase new made`);
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), code!);
      continue;
    }
    for (const line of code!.split('\n')) {
      const command = line.replace(/\s+#.*$/, '').trim();
      if (command.includes('unobase frontend-config')) uncommentConfigDir();
      if (command) type(command);
    }
  }
}

/** The one change the README asks for in a file, in words. */
function uncommentConfigDir(): void {
  const file = join(root, 'unobase', 'unobase-local.yaml');
  const text = readFileSync(file, 'utf8');
  const changed = text.replace('  # config-dir: ../frontend/public ', '  config-dir: ../frontend/public ');
  assert.notEqual(changed, text, 'unobase-local.yaml: no "# config-dir: ../frontend/public" to uncomment');
  writeFileSync(file, changed);
}

/** The page shows `text`, in a browser that has never opened it. */
async function shows(browser: Browser, text: string): Promise<void> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const said: string[] = [];
  page.on('console', (message) => void said.push(message.text()));
  page.on('pageerror', (error) => void said.push(error.message));
  try {
    // The dev server is starting, or reading what has just changed.
    for (let attempt = 1; ; attempt++) {
      try {
        await page.goto('http://localhost:10100');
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

mkdirSync(root, { recursive: true });
let browser: Browser | undefined;
try {
  // What most start with: its package.json says commonjs.
  type('npm init -y');
  follow('README.md', '## Quick start', '## In a monorepo');
  browser = await chromium.launch();
  await shows(browser, 'Hello Ada');
  // Again, elsewhere: the account is there now.
  await shows(browser, 'Hello Ada');
  cwd = root;
  follow('docs/get-started/backend.md', '### Its types, checked', '## Endpoints');
  follow('docs/get-started/first-table.md', '## The table');
  await shows(browser, 'My first note');
  console.log('\nThe quick start and the first table work as written.');
} catch (error) {
  servers.forEach((_, i) => console.error(`\nserver-${i + 1}.log:\n${readFileSync(join(root, `server-${i + 1}.log`), 'utf8')}`));
  throw error;
} finally {
  await browser?.close();
  for (const { pid } of servers) {
    // With what it started: the shell isn't the server.
    if (windows) spawnSync('taskkill', ['/pid', String(pid), '/t', '/f']);
    else process.kill(-pid!);
  }
  if (existsSync(join(root, 'unobase', 'unobase.yaml'))) spawnSync('npx unobase db-reset', { cwd: join(root, 'unobase'), shell, stdio: 'ignore' });
}
