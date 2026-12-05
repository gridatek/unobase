import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { chooseBackend, CliError, findProject, parseEnv } from '../src/project.ts';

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
    writeFileSync(join(dir, 'compose.yaml'), 'services: {}\n');
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    check(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the project is found from a folder inside it; .env, else .env.example', () => {
  withProject({ '.env.example': 'UB_PROJECT_NAME=shop\nUB_DB_PORT=10202\n', 'db/functions/x.sql': '' }, (dir) => {
    const project = findProject(join(dir, 'db', 'functions'));
    assert.equal(project.dir, dir);
    assert.equal(project.name, 'shop');
    assert.equal(project.env['UB_DB_PORT'], '10202');
    writeFileSync(join(dir, '.env'), 'UB_DB_PORT=10302\n');
    assert.equal(findProject(dir).env['UB_DB_PORT'], '10302');
  });
  assert.throws(() => findProject(tmpdir()), /Not in a Unobase project/);
});

test('the backend for dev: asked, set in unobase.json, or the only one', () => {
  withProject({ 'backend-node/package.json': '{}' }, (dir) => {
    assert.equal(chooseBackend(findProject(dir)), 'node');
    assert.equal(chooseBackend(findProject(dir), 'java'), 'java');
    assert.throws(() => chooseBackend(findProject(dir), 'go'), CliError);
  });
  withProject({ 'backend-node/package.json': '{}', 'backend/pom.xml': '' }, (dir) => {
    assert.throws(() => chooseBackend(findProject(dir)), /both backends/);
    writeFileSync(join(dir, 'unobase.json'), '{ "backend": "java" }');
    assert.equal(chooseBackend(findProject(dir)), 'java');
    writeFileSync(join(dir, 'unobase.json'), '{ nope');
    assert.throws(() => findProject(dir), /not valid JSON/);
  });
  withProject({}, (dir) => assert.throws(() => chooseBackend(findProject(dir)), /no backend/));
});
