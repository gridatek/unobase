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
    mkdirSync(join(dir, 'db'));
    mkdirSync(join(dir, 'infra'));
    writeFileSync(join(dir, 'infra', 'compose.yaml'), 'services: {}\n');
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    check(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the project is found from a folder inside it; infra/.env, else infra/.env.example', () => {
  withProject({ 'infra/.env.example': 'UB_PROJECT_NAME=shop\nUB_DB_PORT=10202\n', 'db/functions/x.sql': '' }, (dir) => {
    const project = findProject(join(dir, 'db', 'functions'));
    assert.equal(project.dir, dir);
    assert.equal(project.infra, join(dir, 'infra'));
    assert.equal(project.name, 'shop');
    assert.equal(project.env['UB_DB_PORT'], '10202');
    writeFileSync(join(dir, 'infra', '.env'), 'UB_DB_PORT=10302\n');
    assert.equal(findProject(dir).env['UB_DB_PORT'], '10302');
    // From infra/ too: the project is the folder above it.
    assert.equal(findProject(join(dir, 'infra')).dir, dir);
  });
  assert.throws(() => findProject(tmpdir()), /Not in a Unobase project/);
});

test("another infra folder (unobase.json's infra); a project made before 0.5 is told to move its files", () => {
  const dir = mkdtempSync(join(tmpdir(), 'unobase-cli-'));
  try {
    mkdirSync(join(dir, 'db'));
    mkdirSync(join(dir, 'docker'));
    writeFileSync(join(dir, 'docker', 'compose.yaml'), 'services: {}\n');
    writeFileSync(join(dir, 'docker', '.env'), 'UB_DB_PORT=10402\n');
    writeFileSync(join(dir, 'unobase.json'), '{ "infra": "docker" }');
    assert.equal(findProject(dir).infra, join(dir, 'docker'));
    assert.equal(findProject(dir).env['UB_DB_PORT'], '10402');

    rmSync(join(dir, 'unobase.json'));
    rmSync(join(dir, 'docker'), { recursive: true });
    writeFileSync(join(dir, 'compose.yaml'), 'services: {}\n');
    assert.throws(() => findProject(dir), /move compose\.yaml, \.env and \.env\.example into infra\//);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unobase.json: its settings, or an error naming it', () => {
  withProject({ 'unobase.json': '{ "apiTypes": { "out": "types.ts" } }' }, (dir) => {
    assert.deepEqual(findProject(dir).settings, { apiTypes: { out: 'types.ts' } });
    writeFileSync(join(dir, 'unobase.json'), '{ nope');
    assert.throws(() => findProject(dir), /not valid JSON/);
  });
});

test('the Unobase repository is recognized by framework/packages/core', () => {
  withProject({ 'framework/packages/core/package.json': '{}' }, (dir) => {
    assert.equal(workspaceRoot(join(dir, 'db')), dir);
  });
  assert.equal(workspaceRoot(tmpdir()), null);
});
