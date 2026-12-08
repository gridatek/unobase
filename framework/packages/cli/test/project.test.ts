import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { findProject, parseEnv, workspaceRoot } from '../src/project.ts';

test('.env: KEY=value, comments, quotes', () => {
  assert.deepEqual(
    parseEnv('# comment\nA=1\n\nB = two words \nC="quoted # not a comment"\nD=\'x\'\nE=\nnot a line\nF=a=b\r\n'),
    { A: '1', B: 'two words', C: 'quoted # not a comment', D: 'x', E: '', F: 'a=b' },
  );
});

function withProject(files: Record<string, string>, check: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'unobase-cli-'));
  try {
    mkdirSync(join(dir, 'unobase', 'db'), { recursive: true });
    writeFileSync(join(dir, 'unobase', 'compose.yaml'), 'services: {}\n');
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    check(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the project is found from a folder inside it; unobase/.env, else unobase/.env.example', () => {
  withProject(
    { 'unobase/.env.example': 'UB_PROJECT_NAME=shop\nUB_DB_PORT=10202\n', 'unobase/db/functions/x.sql': '' },
    (dir) => {
      const project = findProject(join(dir, 'unobase', 'db', 'functions'));
      assert.equal(project.dir, dir);
      assert.equal(project.unobase, join(dir, 'unobase'));
      assert.equal(project.db, join(dir, 'unobase', 'db'));
      assert.equal(project.name, 'shop');
      assert.equal(project.env['UB_DB_PORT'], '10202');
      writeFileSync(join(dir, 'unobase', '.env'), 'UB_DB_PORT=10302\n');
      assert.equal(findProject(dir).env['UB_DB_PORT'], '10302');
      // From unobase/ too: the project is the folder above it.
      assert.equal(findProject(join(dir, 'unobase')).dir, dir);
    },
  );
  assert.throws(() => findProject(tmpdir()), /Not in a Unobase project/);
});

test('a project made by an older version is told what to move', () => {
  const dir = mkdtempSync(join(tmpdir(), 'unobase-cli-'));
  try {
    // 0.5: infra/ and db/ side by side.
    mkdirSync(join(dir, 'db'));
    mkdirSync(join(dir, 'infra'));
    writeFileSync(join(dir, 'infra', 'compose.yaml'), 'services: {}\n');
    assert.throws(
      () => findProject(dir),
      /made by 0\.5: move db\/, infra\/\.env, .*compose\.yaml is the framework's now/,
    );
    // Before 0.5: compose.yaml in the project folder.
    rmSync(join(dir, 'infra'), { recursive: true });
    writeFileSync(join(dir, 'compose.yaml'), 'services: {}\n');
    assert.throws(
      () => findProject(dir),
      /made before 0\.5: move db\/, \.env, \.env\.example and unobase\.json into unobase\//,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unobase/unobase.json: its settings, or an error naming it', () => {
  withProject({ 'unobase/unobase.json': '{ "apiTypes": { "out": "types.ts" } }' }, (dir) => {
    assert.deepEqual(findProject(dir).settings, { apiTypes: { out: 'types.ts' } });
    writeFileSync(join(dir, 'unobase', 'unobase.json'), '{ nope');
    assert.throws(() => findProject(dir), /not valid JSON/);
  });
});

test('the Unobase repository is recognized by framework/packages/core', () => {
  withProject({ 'framework/packages/core/package.json': '{}' }, (dir) => {
    assert.equal(workspaceRoot(join(dir, 'db')), dir);
  });
  assert.equal(workspaceRoot(tmpdir()), null);
});
