import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { test } from 'node:test';

const REPO = resolve(import.meta.dirname, '../../../..');

/**
 * Where each command of a README's bash blocks runs, in order, from the repository's root (`.`), following its `cd`s:
 * [folder, command] for each command (`a && b` is two).
 */
function commands(file: string): [string, string][] {
  const text = readFileSync(resolve(REPO, file), 'utf8');
  let cwd = '.';
  const run: [string, string][] = [];
  for (const block of text.matchAll(/```bash\n([\s\S]*?)```/g)) {
    for (const line of block[1]!.split('\n')) {
      for (const part of line.replace(/#.*$/, '').split('&&')) {
        const command = part.trim();
        if (!command) continue;
        const cd = /^cd (\S+)$/.exec(command);
        if (cd) cwd = posix.normalize(posix.join(cwd, cd[1]!));
        else run.push([cwd, command]);
      }
    }
  }
  return run;
}

for (const file of ['README.md', 'framework/packages/cli/README.md']) {
  test(`${file}: the unobase commands in unobase/, the others in the project folder`, () => {
    const run = commands(file);
    assert.ok(run.some(([, command]) => command.startsWith('npx unobase init')), 'it has a quick start');
    for (const [cwd, command] of run) {
      const where = /(^|\s)npx unobase /.test(command) ? 'unobase' : command.startsWith('mkdir') ? cwd : '.';
      assert.equal(cwd, where, `${command}: run in ${cwd}`);
    }
  });
}

/** The docs a builder or a contributor types commands from, on their machine. Not docs/deploy/: bash on a server. */
function typedDocs(): string[] {
  const docs = (dir: string): string[] =>
    readdirSync(resolve(REPO, dir), { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? (e.name === 'deploy' ? [] : docs(`${dir}/${e.name}`)) : e.name.endsWith('.md') ? [`${dir}/${e.name}`] : [],
    );
  return ['README.md', 'framework/packages/cli/README.md', ...docs('docs')];
}

test("no && in the commands to type: Windows PowerShell 5.1 (Windows' default) refuses it, one command per line", () => {
  const found: string[] = [];
  for (const file of typedDocs()) {
    const text = readFileSync(resolve(REPO, file), 'utf8');
    // Shell blocks, and inline code outside the other blocks (package.json scripts run in cmd.exe or sh: && is fine).
    const shell = [...text.matchAll(/```(?:bash|sh|shell|powershell)\n([\s\S]*?)```/g)].map((m) => m[1]!);
    const inline = [...text.replace(/```[\s\S]*?```/g, '').matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!);
    for (const code of [...shell, ...inline]) {
      for (const line of code.split('\n')) if (line.replace(/#.*$/, '').includes('&&')) found.push(`${file}: ${line.trim()}`);
    }
  }
  assert.deepEqual(found, []);
});

test("README.md: the frontend's config.json written before the frontend starts, and read by it", () => {
  const run = commands('README.md');
  const at = run.findIndex(([, command]) => command.startsWith('npx unobase frontend-config'));
  assert.ok(at >= 0, 'the quick start runs npx unobase frontend-config');
  const text = readFileSync(resolve(REPO, 'README.md'), 'utf8');
  // The frontend reads it (loadConfig), no address written in its code.
  assert.match(text, /await loadConfig\(\)/);
  assert.doesNotMatch(text, /createClient\(\{ baseUrl: 'http:\/\/localhost/);
});

test("the Oracle guide's storage volume is storage.local.path, absolute: config.yaml's relative path depends on the image's layout", () => {
  const guide = readFileSync(resolve(REPO, 'docs/deploy/backend-oracle-cloud.md'), 'utf8');
  const volume = /- storage:(\S+)/.exec(guide)?.[1];
  assert.ok(volume?.startsWith('/'), `the volume: ${volume}`);
  assert.match(guide, new RegExp(`path: ${volume}\\b`), 'storage.local.path names the volume');
});

test("cli.md: an older Unobase folder gets init's .gitignore by hand (data/)", () => {
  const cli = readFileSync(resolve(REPO, 'docs/get-started/cli.md'), 'utf8');
  assert.match(cli, /^- \*\*From 0\.9:\*\*.*`unobase\/\.gitignore`.*`data\/`/m);
});

test("cli.md: an older Unobase folder gets services.mailpit-smtp by hand (Mailpit's SMTP port)", () => {
  const cli = readFileSync(resolve(REPO, 'docs/get-started/cli.md'), 'utf8');
  assert.match(cli, /^- \*\*From 0\.9:\*\*.*`services\.mailpit-smtp`.*`unobase-local\.yaml`/m);
});
