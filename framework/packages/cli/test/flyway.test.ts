// The Flyway command line the CLI downloads (docs/database/migrations.md): the archive of this system, checked by its
// sha256, kept once per machine in the user's cache folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { CliError } from '../src/project.ts';
import { FLYWAY_ARCHIVES, FLYWAY_IMAGE, FLYWAY_VERSION, flywayArchive, flywayCache, installFlyway, progressLine } from '../src/flyway.ts';

test('the archive of each system; Linux on arm64 has none: Docker there', () => {
  assert.equal(flywayArchive('win32', 'x64', false).file, `flyway-commandline-${FLYWAY_VERSION}-windows-x64.zip`);
  // Windows on Arm runs x64 programs (and their Java runtime) through its emulation.
  assert.equal(flywayArchive('win32', 'arm64', false).file, `flyway-commandline-${FLYWAY_VERSION}-windows-x64.zip`);
  assert.equal(flywayArchive('darwin', 'arm64', false).file, `flyway-commandline-${FLYWAY_VERSION}-macosx-arm64.tar.gz`);
  assert.equal(flywayArchive('darwin', 'x64', false).file, `flyway-commandline-${FLYWAY_VERSION}-macosx-x64.tar.gz`);
  assert.equal(flywayArchive('linux', 'x64', false).file, `flyway-commandline-${FLYWAY_VERSION}-linux-x64.tar.gz`);
  assert.equal(flywayArchive('linux', 'x64', true).file, `flyway-commandline-${FLYWAY_VERSION}-linux-alpine-x64.tar.gz`, 'musl');
  for (const archive of Object.values(FLYWAY_ARCHIVES)) assert.match(archive.sha256, /^[0-9a-f]{64}$/);
  assert.throws(
    () => flywayArchive('linux', 'arm64', false),
    (error: Error) => error instanceof CliError && /linux arm64/.test(error.message) && /migrate\.runner: docker/.test(error.message),
  );
});

test("the cache: one per machine, in the user's cache folder", () => {
  const v = FLYWAY_VERSION;
  assert.equal(flywayCache('win32', { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }, 'C:\\Users\\a'), join('C:\\Users\\a\\AppData\\Local', 'unobase', 'flyway', v));
  assert.equal(flywayCache('darwin', {}, '/Users/a'), join('/Users/a', 'Library', 'Caches', 'unobase', 'flyway', v));
  assert.equal(flywayCache('linux', { XDG_CACHE_HOME: '/x' }, '/home/a'), join('/x', 'unobase', 'flyway', v));
  assert.equal(flywayCache('linux', {}, '/home/a'), join('/home/a', '.cache', 'unobase', 'flyway', v));
});

/** An archive like Flyway's: flyway-<version>/flyway and flyway.cmd. */
function fakeArchive(dir: string): { file: string; bytes: Buffer } {
  const content = join(dir, 'content', `flyway-${FLYWAY_VERSION}`);
  mkdirSync(content, { recursive: true });
  writeFileSync(join(content, 'flyway'), '#!/bin/sh\necho fake\n', { mode: 0o755 });
  writeFileSync(join(content, 'flyway.cmd'), '@echo fake\r\n');
  const file = join(dir, 'archive.tar.gz');
  const tar = process.platform === 'win32' ? join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  const result = spawnSync(tar, ['-czf', file, '-C', join(dir, 'content'), `flyway-${FLYWAY_VERSION}`]);
  assert.equal(result.status, 0, String(result.stderr));
  return { file: 'archive.tar.gz', bytes: readFileSync(file) };
}

async function serve(bytes: Buffer): Promise<{ base: string; requests: () => number; close: () => Promise<void> }> {
  let requests = 0;
  const server = createServer((request, response) => {
    requests++;
    if (request.url !== '/archive.tar.gz') return void response.writeHead(404).end();
    response.writeHead(200, { 'Content-Length': bytes.length }).end(bytes);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    requests: () => requests,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

test('install: downloads once, checks the sha256, unpacks; the next one reuses it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unobase-flyway-'));
  const server = await serve(fakeArchive(dir).bytes);
  try {
    const bytes = readFileSync(join(dir, 'archive.tar.gz'));
    const archive = { file: 'archive.tar.gz', sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
    const cache = join(dir, 'cache', FLYWAY_VERSION);
    const lines: string[] = [];
    const received: number[] = [];
    const flyway = await installFlyway({
      cache,
      archive,
      base: server.base,
      log: (line) => lines.push(line),
      progress: (bytes) => received.push(bytes),
    });
    assert.equal(received.at(-1), bytes.length, 'the progress reaches the whole archive');
    assert.equal(flyway, resolve(cache, `flyway-${FLYWAY_VERSION}`, process.platform === 'win32' ? 'flyway.cmd' : 'flyway'));
    assert.ok(existsSync(flyway));
    assert.ok(lines.some((line) => line.includes(`Flyway ${FLYWAY_VERSION}`)), lines.join('\n'));
    assert.equal(server.requests(), 1);
    // Installed: nothing downloaded again.
    assert.equal(await installFlyway({ cache, archive, base: server.base, log: () => {} }), flyway);
    assert.equal(server.requests(), 1);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('install: a wrong sha256 is refused, and leaves nothing in the cache', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unobase-flyway-'));
  const { bytes } = fakeArchive(dir);
  const server = await serve(bytes);
  try {
    const cache = join(dir, 'cache', FLYWAY_VERSION);
    const archive = { file: 'archive.tar.gz', sha256: '0'.repeat(64), size: bytes.length };
    await assert.rejects(
      installFlyway({ cache, archive, base: server.base, log: () => {} }),
      (error: Error) => error instanceof CliError && /sha256/.test(error.message),
    );
    assert.deepEqual(existsSync(join(dir, 'cache')) ? readdirSync(join(dir, 'cache'), { recursive: true }) : [], []);
    // Not found: the URL in the error.
    await assert.rejects(
      installFlyway({ cache, archive: { ...archive, file: 'missing.tar.gz' }, base: server.base, log: () => {} }),
      (error: Error) => error instanceof CliError && /404/.test(error.message) && /missing\.tar\.gz/.test(error.message),
    );
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("install: a download that fails says why; one interrupted is cleaned by the next, not one still running", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unobase-flyway-'));
  const { bytes } = fakeArchive(dir);
  const server = await serve(bytes);
  const half = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Length': bytes.length }).write(bytes.subarray(0, 50));
    setTimeout(() => response.destroy(), 50);
  });
  await new Promise<void>((done) => half.listen(0, '127.0.0.1', done));
  try {
    const cache = join(dir, 'cache', FLYWAY_VERSION);
    const archive = { file: 'archive.tar.gz', sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
    const fails = (base: string, why: RegExp) =>
      assert.rejects(installFlyway({ cache, archive, base, log: () => {} }), (e: Error) => e instanceof CliError && why.test(e.message));
    await fails('http://127.0.0.1:9', /download failed.*(ECONNREFUSED|bad port)/);
    await fails(`http://127.0.0.1:${(half.address() as AddressInfo).port}`, /download failed.*(closed|terminated)/);

    const ended = spawnSync(process.execPath, ['--version']).pid;
    const [interrupted, running] = [`.${FLYWAY_VERSION}-${ended}-a`, `.${FLYWAY_VERSION}-${process.ppid}-b`];
    for (const name of [interrupted, running]) mkdirSync(join(dir, 'cache', name), { recursive: true });
    await installFlyway({ cache, archive, base: server.base, log: () => {} });
    assert.deepEqual(readdirSync(join(dir, 'cache')).sort(), [running, FLYWAY_VERSION].sort());
  } finally {
    half.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the same Flyway as the Docker image's: one version for both", () => {
  const compose = readFileSync(resolve(import.meta.dirname, '../compose/compose.yaml'), 'utf8');
  assert.equal(FLYWAY_IMAGE, `flyway/flyway:${FLYWAY_VERSION}-alpine`);
  assert.ok(compose.includes(`image: ${FLYWAY_IMAGE}`));
  const testing = readFileSync(resolve(import.meta.dirname, '../../testing/src/database.ts'), 'utf8');
  assert.ok(testing.includes(`'${FLYWAY_IMAGE}'`));
});

test('unobase flyway: install is its one subcommand, run anywhere (no project needed)', () => {
  for (const args of [['flyway'], ['flyway', 'remove']]) {
    const run = spawnSync(process.execPath, [resolve(import.meta.dirname, '../src/main.ts'), ...args], { cwd: tmpdir(), encoding: 'utf8' });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /Usage: unobase flyway install/);
  }
  const help = spawnSync(process.execPath, [resolve(import.meta.dirname, '../src/main.ts'), 'help'], { encoding: 'utf8' });
  assert.match(help.stdout, /flyway install/);
});

test('the progress: one line rewritten in a terminal; in a log (CI), a line at each 10%', () => {
  let terminal = '';
  const live = progressLine((text) => (terminal += text), true, 200 * 1048576);
  for (const bytes of [0, 50, 100, 150, 200].map((mb) => mb * 1048576)) live(bytes);
  assert.equal(terminal, '\r  0% of 200 MB\r  25% of 200 MB\r  50% of 200 MB\r  75% of 200 MB\r  100% of 200 MB\n');
  const lines: string[] = [];
  const logged = progressLine((text) => lines.push(text), false, 100);
  for (let bytes = 0; bytes <= 100; bytes += 5) logged(bytes);
  assert.deepEqual(lines, ['10', '20', '30', '40', '50', '60', '70', '80', '90', '100'].map((p) => `  ${p}% of 0 MB\n`));
});

test('two installs at once (projects migrating in parallel): both get the one copy, neither breaks the other', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unobase-flyway-'));
  const { bytes } = fakeArchive(dir);
  const server = await serve(bytes);
  try {
    const archive = { file: 'archive.tar.gz', sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
    const cache = join(dir, 'cache', FLYWAY_VERSION);
    const install = () => installFlyway({ cache, archive, base: server.base, log: () => {} });
    const [a, b] = await Promise.all([install(), install()]);
    assert.equal(a, b);
    assert.ok(existsSync(a));
    // Nothing left of either's work: only the version's folder.
    assert.deepEqual(readdirSync(join(dir, 'cache')), [FLYWAY_VERSION]);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('install: a folder without Flyway in it (an interrupted copy, by hand) is replaced', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unobase-flyway-'));
  const { bytes } = fakeArchive(dir);
  const server = await serve(bytes);
  try {
    const archive = { file: 'archive.tar.gz', sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
    const cache = join(dir, 'cache', FLYWAY_VERSION);
    mkdirSync(join(cache, 'leftover'), { recursive: true });
    writeFileSync(join(cache, 'leftover', 'half.jar'), 'x');
    const flyway = await installFlyway({ cache, archive, base: server.base, log: () => {} });
    assert.ok(existsSync(flyway));
    assert.ok(!existsSync(join(cache, 'leftover')), 'the leftover is gone');
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
