import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
