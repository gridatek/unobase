import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { findProject, loadProject, workspaceRoot } from '../src/project.ts';

const CONFIG = 'project: shop\n';

function withProject(files: Record<string, string>, check: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'unobase-cli-'));
  try {
    mkdirSync(join(dir, 'unobase', 'db'), { recursive: true });
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    check(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the project is the one whose Unobase folder the command runs in; its local settings come from its unobase.yaml', () => {
  withProject({ 'unobase/unobase.yaml': CONFIG, 'unobase/db/functions/x.sql': '' }, (dir) => {
    const project = findProject(join(dir, 'unobase'));
    assert.equal(project.dir, dir, 'the project folder: the one above');
    assert.equal(project.unobase, join(dir, 'unobase'));
    assert.equal(project.db, join(dir, 'unobase', 'db'));
    assert.equal(project.name, 'shop');
    assert.equal(project.env['db.name'], undefined, 'nothing made up: not written');
    assert.equal(project.configFile, join(dir, 'unobase', 'unobase.yaml'));
    assert.ok(!existsSync(join(dir, 'unobase', '.env')), 'no file written');
    writeFileSync(
      join(dir, 'unobase', 'unobase.yaml'),
      `${CONFIG}environments:\n  local:\n    db:\n      port: 10302\n    storage:\n      type: s3\n`,
    );
    assert.equal(findProject(join(dir, 'unobase')).env['storage.type'], 's3');
    assert.equal(findProject(join(dir, 'unobase')).env['db.port'], '10302', 'the port as written');
    // Nothing searched: not from a folder inside it, nor from the project folder (told where to go).
    assert.throws(
      () => findProject(join(dir, 'unobase', 'db', 'functions')),
      /^Error: No unobase\.yaml in .*functions: run the command in the project's Unobase folder/,
    );
    assert.throws(() => findProject(dir), /No unobase\.yaml in .*It is in unobase\/: cd unobase, then run it again\.$/);
  });
  assert.throws(() => findProject(tmpdir()), /No unobase\.yaml in/);
});

test('unobase.yaml is required: no older layout is looked for', () => {
  withProject({ 'unobase/.env.example': 'db.port=10302\n' }, (dir) => {
    assert.throws(() => findProject(dir), (e: Error) => /No unobase\.yaml in/.test(e.message) && !/before|0\.\d/.test(e.message));
    assert.throws(() => findProject(join(dir, 'unobase')), (e: Error) => /No unobase\.yaml in/.test(e.message) && !/before|0\.\d/.test(e.message));
    assert.throws(() => loadProject(dir), (e: Error) => /unobase\.yaml is missing/.test(e.message) && !/before|0\.\d/.test(e.message));
    writeFileSync(join(dir, 'unobase', 'unobase.yaml'), CONFIG);
    assert.equal(findProject(join(dir, 'unobase')).name, 'shop');
  });
});

test('the Unobase folder: any name, the one with unobase.yaml; one per project', () => {
  withProject({ 'database/unobase.yaml': CONFIG, 'database/db/functions/x.sql': '' }, (dir) => {
    const project = findProject(join(dir, 'database'));
    assert.equal(project.dir, dir);
    assert.equal(project.unobase, join(dir, 'database'));
    assert.equal(project.db, join(dir, 'database', 'db'));
    assert.equal(project.configFile, join(dir, 'database', 'unobase.yaml'));
    assert.throws(() => findProject(dir), /It is in database\/: cd database/);
    // unobase/ (withProject's, without unobase.yaml) is just another folder; a second one with it is refused.
    writeFileSync(join(dir, 'unobase', 'unobase.yml'), CONFIG);
    assert.throws(
      () => loadProject(dir),
      /two folders with unobase\.yaml, (database\/ and unobase\/|unobase\/ and database\/)/,
    );
    // Run in either of them, refused too: a copy would be the same project (its name), its containers and database.
    for (const folder of ['unobase', 'database']) {
      assert.throws(
        () => findProject(join(dir, folder)),
        /two folders with unobase\.yaml, (database\/ and unobase\/|unobase\/ and database\/)/,
        folder,
      );
    }
  });
});

test('one Unobase folder is one, however its path is written; a copy the commands skip is refused', () => {
  withProject({ 'unobase/unobase.yaml': CONFIG }, (dir) => {
    // Written in other letters (cd UNOBASE, on Windows and macOS), or through a link to it: the same folder.
    const caseInsensitive = existsSync(join(dir, 'UNOBASE'));
    if (caseInsensitive) assert.equal(findProject(join(dir, 'UNOBASE')).name, 'shop');
    symlinkSync(join(dir, 'unobase'), join(dir, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.equal(findProject(join(dir, 'link')).name, 'shop');
    // A copy in a folder the search skips (hidden, node_modules), run in: refused, as any second one.
    for (const copy of ['.backup', 'node_modules']) {
      mkdirSync(join(dir, copy));
      writeFileSync(join(dir, copy, 'unobase.yaml'), CONFIG);
      assert.throws(
        () => findProject(join(dir, copy)),
        (e: Error) => e.message.endsWith(`has two folders with unobase.yaml, ${copy}/ and unobase/: one per project.`),
        copy,
      );
      rmSync(join(dir, copy), { recursive: true });
    }
  });
});

test('unobase.yml works too, but not next to unobase.yaml', () => {
  withProject({ 'unobase/unobase.yml': CONFIG }, (dir) => {
    const project = findProject(join(dir, 'unobase'));
    assert.equal(project.config.file, 'unobase.yml');
    assert.equal(project.configFile, join(dir, 'unobase', 'unobase.yml'));
    writeFileSync(join(dir, 'unobase', 'unobase.yaml'), CONFIG);
    assert.throws(() => findProject(join(dir, 'unobase')), /has both unobase\.yaml and unobase\.yml: keep one/);
  });
});

test('a folder of another layout is no project: no unobase.yaml, nothing about older versions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'unobase-cli-'));
  try {
    // 0.5: infra/ and db/ side by side.
    mkdirSync(join(dir, 'db'));
    mkdirSync(join(dir, 'infra'));
    writeFileSync(join(dir, 'infra', 'compose.yaml'), 'services: {}\n');
    assert.throws(() => findProject(dir), (e: Error) => /No unobase\.yaml in/.test(e.message) && !/0\.5|move db/.test(e.message));
    // Before 0.5: compose.yaml in the project folder.
    rmSync(join(dir, 'infra'), { recursive: true });
    writeFileSync(join(dir, 'compose.yaml'), 'services: {}\n');
    assert.throws(() => findProject(dir), (e: Error) => /No unobase\.yaml in/.test(e.message) && !/0\.5|move db/.test(e.message));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the Unobase repository is recognized by framework/packages/core', () => {
  withProject({ 'framework/packages/core/package.json': '{}' }, (dir) => {
    assert.equal(workspaceRoot(join(dir, 'db')), dir);
  });
  assert.equal(workspaceRoot(tmpdir()), null);
});

test('pnpm exec moved the command to the package folder: the message says so, and to use npx', () => {
  withProject({ 'unobase/unobase.yaml': CONFIG }, (dir) => {
    const pnpmExec = { npm_config_user_agent: 'pnpm/10.0.0 npm/? node/v26.5.0 win32 x64', npm_command: 'exec' };
    assert.throws(
      () => findProject(dir, pnpmExec),
      (e: Error) => e.message.includes(`pnpm exec runs the command in the package's folder (${dir}), not in the one you typed it in: run npx unobase in unobase/.`),
    );
    // Run as typed (npx, yarn exec, a script that cds): the folder it runs in, as always.
    assert.equal(findProject(join(dir, 'unobase'), pnpmExec).name, 'shop');
  });
});

test('npx in npm workspaces runs in the package folder: the folder it was typed in (INIT_CWD) is the one', () => {
  withProject({ 'unobase/unobase.yaml': CONFIG }, (dir) => {
    // npx moved the command up to the package folder; INIT_CWD is where it was typed, the Unobase folder.
    assert.equal(findProject(dir, { INIT_CWD: join(dir, 'unobase') }).name, 'shop');
    // Only from below the folder it runs in: elsewhere (a script that cds away), the folder it runs in, as always.
    assert.throws(() => findProject(join(dir, 'other'), { INIT_CWD: join(dir, 'unobase') }), /No unobase\.yaml in /);
    // INIT_CWD without unobase.yaml: the usual message.
    assert.throws(() => findProject(dir, { INIT_CWD: dir }), /It is in unobase\/: cd unobase/);
  });
});

test('a command typed in a subfolder of the Unobase folder and run in it (Nx, an npm script): the Unobase folder', () => {
  withProject({ 'unobase/unobase.yaml': CONFIG, 'unobase/db/migrations/.gitkeep': '' }, (dir) => {
    assert.equal(findProject(join(dir, 'unobase'), { INIT_CWD: join(dir, 'unobase', 'db', 'migrations') }).name, 'shop');
  });
});

test('INIT_CWD in a folder whose name starts with two dots (..cache) is below: the folder typed in', () => {
  withProject({ '..cache/unobase.yaml': CONFIG }, (dir) => {
    assert.equal(findProject(dir, { INIT_CWD: join(dir, '..cache') }).name, 'shop');
  });
});
