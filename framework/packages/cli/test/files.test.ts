import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { createFile, nextOrder, nextVersion, plan, slug } from '../src/files.ts';
import { CliError, findProject } from '../src/project.ts';

test('names become snake_case', () => {
  assert.equal(slug('Add invoices'), 'add_invoices');
  assert.equal(slug('createInvoice'), 'create_invoice');
  assert.equal(slug('  list-my  projects!'), 'list_my_projects');
  assert.throws(() => slug('42 things'), CliError);
  assert.throws(() => slug('---'), CliError);
});

test('migrations: one more than the highest version', () => {
  assert.equal(nextVersion([]), 1);
  assert.equal(nextVersion(['V1__init.sql', 'V7_2__later.sql', 'V5.3__other.sql']), 8);
  assert.equal(nextVersion(['V1__a.sql', 'V12__b.sql', 'V9__c.sql', 'README.md']), 13);
});

test('repeatables: the next multiple of 10 in their group', () => {
  assert.equal(nextOrder([], 2), '010');
  assert.equal(nextOrder(['R__2_010_a.sql', 'R__2_025_b.sql', 'R__3_090_other_group.sql'], 2), '030');
  assert.equal(nextOrder(['R__2_100_a.sql'], 2), '110');
  assert.throws(() => nextOrder(['R__2_995_a.sql'], 2), /No order number left/);
});

test('each kind: its folder, its group and a starting content', () => {
  const migration = plan('migration', 'add invoices', ['V3__x.sql']);
  assert.equal(migration.fileName, 'V4__add_invoices.sql');
  // How to write a table of users' rows, as a comment: nothing runs until something is written.
  assert.match(migration.content, /owner_id .* REFERENCES ub\.users .*[^]*ENABLE ROW LEVEL SECURITY[^]*CREATE POLICY/);
  assert.match(migration.content, /docs\/get-started\/first-table\.md/);
  assert.deepEqual(migration.content.split('\n').filter((line) => line !== '' && !line.startsWith('--')), []);
  const fn = plan('function', 'list invoices', ['R__2_020_x.sql']);
  assert.deepEqual([fn.folder, fn.fileName], ['functions', 'R__2_030_list_invoices.sql']);
  assert.match(fn.content, /CREATE OR REPLACE FUNCTION fn\.list_invoices\(\)/);
  // It needs a login, and the file says how to open it; not opened by that.
  assert.match(fn.content, /needs a login.*@public/);
  assert.doesNotMatch(fn.content, /COMMENT ON .*@public/);
  const shared = plan('seed', 'countries', []);
  assert.deepEqual([shared.folder, shared.fileName], ['seeds/shared', 'R__3_010_countries.sql']);
  const local = plan('seed', 'demo users', [], 'local');
  assert.deepEqual([local.folder, local.fileName], ['seeds/local', 'R__4_010_demo_users.sql']);
  // The project's own environment: its folder is made.
  const qa = plan('seed', 'testers', [], 'qa-eu');
  assert.deepEqual([qa.folder, qa.fileName], ['seeds/qa-eu', 'R__4_010_testers.sql']);
  assert.throws(() => plan('seed', 'x', [], 'Prod'), /--env must be/);
  assert.throws(() => plan('seed', 'plans', [], 'production'), /Seeds never run in production: put the data production needs in a migration/);
  assert.throws(() => plan('seed', 'x', [], '../x'), /--env must be/);
});

test('creates the file in the project, once per name', () => {
  const dir = mkdtempSync(join(tmpdir(), 'unobase-cli-'));
  try {
    mkdirSync(join(dir, 'unobase', 'db', 'migrations'), { recursive: true });
    writeFileSync(join(dir, 'unobase', 'unobase.yaml'), 'project: shop\n');
    writeFileSync(join(dir, 'unobase', 'db', 'migrations', 'V1__create_auth.sql'), '');
    const project = findProject(join(dir, 'unobase'));

    assert.equal(createFile(project, 'migration', 'add invoices'), 'db/migrations/V2__add_invoices.sql');
    assert.match(readFileSync(join(dir, 'unobase/db/migrations/V2__add_invoices.sql'), 'utf8'), /^-- /);
    assert.throws(() => createFile(project, 'migration', 'add invoices'), /V2__add_invoices.sql already exists/);
    const older = join(project.db, 'migrations', 'older');
    mkdirSync(older);
    writeFileSync(join(older, 'V12.1__payments.sql'), '');
    assert.equal(createFile(project, 'migration', 'tax'), 'db/migrations/V13__tax.sql');
    assert.throws(() => createFile(project, 'migration', 'payments'), /V12.1__payments.sql already exists/);
    // A missing folder is created; a new environment gets its own file (none in unobase.yaml), so the two still match.
    assert.equal(createFile(project, 'seed', 'admins', 'staging'), 'db/seeds/staging/R__4_010_admins.sql');
    assert.match(readFileSync(join(dir, 'unobase', 'unobase-staging.yaml'), 'utf8'), /^# The staging environment/);
    assert.equal(readFileSync(join(dir, 'unobase', 'unobase.yaml'), 'utf8'), 'project: shop\n');
    assert.deepEqual(findProject(join(dir, 'unobase')).config.sources, { staging: 'unobase-staging.yaml' });
    createFile(findProject(join(dir, 'unobase')), 'seed', 'more admins', 'staging');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unobase new: a kind of file there is none of (a policy goes in the migration of its table)', () => {
  const run = spawnSync(process.execPath, [resolve(import.meta.dirname, '../src/main.ts'), 'new', 'policy', 'invoices'], {
    cwd: tmpdir(),
    encoding: 'utf8',
  });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /Usage: unobase new migration\|function\|seed <name>/);
  const help = spawnSync(process.execPath, [resolve(import.meta.dirname, '../src/main.ts'), 'help'], { encoding: 'utf8' });
  assert.doesNotMatch(help.stdout, /new policy/);
});

test('unobase new migration reports an invalid version without a stack trace', () => {
  const dir = mkdtempSync(join(tmpdir(), 'unobase-cli-'));
  try {
    mkdirSync(join(dir, 'db', 'migrations'), { recursive: true });
    writeFileSync(join(dir, 'unobase.yaml'), 'project: shop\n');
    writeFileSync(join(dir, 'db', 'migrations', 'V1a__x.sql'), '');
    const run = spawnSync(process.execPath, [resolve(import.meta.dirname, '../src/main.ts'), 'new', 'migration', 'tax'], {
      cwd: dir, encoding: 'utf8',
    });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /V1a__x.sql: invalid version '1a'/);
    assert.doesNotMatch(run.stderr, /\n\s+at /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
