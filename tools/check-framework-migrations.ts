/**
 * From 1.0 on, released framework migrations are never edited (docs/database/migrations.md): a database migrated by an earlier
 * release would refuse to start with the new one. Fails when a file of framework/packages/core/sql/migrations in the last release
 * tag (v1.0.0 or later) was changed, renamed or deleted since. New migrations are fine. Before 1.0, migrations are
 * edited in place: nothing is checked. Needs the tags (fetch-depth: 0 in CI).
 *
 *   node tools/check-framework-migrations.ts
 */
import { execFileSync } from 'node:child_process';

const MIGRATIONS = 'framework/packages/core/sql/migrations';
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();

const tags = git('tag', '--list', 'v*', '--sort=-v:refname', '--merged', 'HEAD').split('\n').filter(Boolean);
const release = tags[0];
if (!release) {
  console.log('No release tag yet: nothing to check.');
  process.exit(0);
}
if (/^v0./.test(release)) {
  console.log(`Last release ${release}: before 1.0, framework migrations are edited in place; nothing to check.`);
  process.exit(0);
}

const released = git('ls-tree', '-r', '--name-only', release, '--', MIGRATIONS).split('\n').filter(Boolean);
// Committed or not: compared with the working tree.
const changed = new Set(git('diff', '--name-only', release, '--', MIGRATIONS).split('\n').filter(Boolean));
const problems = released.filter((file) => changed.has(file));

if (problems.length > 0) {
  console.error(
    `These framework migrations were released in ${release} and changed since. Released migrations must not be ` +
      `edited: undo the change and add a new migration instead.\n  - ${problems.join('\n  - ')}`,
  );
  process.exit(1);
}
console.log(`${released.length} framework migrations released in ${release}, unchanged.`);
