/**
 * The Flyway command line the CLI downloads (docs/database/migrations.md, "migrate.runner"): the open-source release
 * from Flyway's GitHub (Apache 2.0, the same Flyway as the flyway/flyway image), the archive of this system with its
 * own Java runtime, checked by its sha256, kept once per machine in the user's cache folder for every project.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { CliError } from './project.ts';

/** The Flyway of the CLI: the same version as the image of compose.yaml (a test checks). */
export const FLYWAY_VERSION = '13.13.0';

/** The same Flyway as an image (migrate.runner: docker; amd64 and arm64): compose.yaml's. */
export const FLYWAY_IMAGE = `flyway/flyway:${FLYWAY_VERSION}-alpine`;

export interface FlywayArchive {
  file: string;
  sha256: string;
  /** Its size, in bytes. */
  size: number;
}

/** Each system's archive of FLYWAY_VERSION, and its sha256 (GitHub's release, github.com/flyway/flyway/releases). */
export const FLYWAY_ARCHIVES: Record<string, FlywayArchive> = {
  'windows-x64': {
    file: `flyway-commandline-${FLYWAY_VERSION}-windows-x64.zip`,
    sha256: '782dcb9a8ad1fd26c73f8995f2ab6ca60c65fb166714c91fd34c30586cc22949',
    size: 373567329,
  },
  'macosx-arm64': {
    file: `flyway-commandline-${FLYWAY_VERSION}-macosx-arm64.tar.gz`,
    sha256: '2853eaa862d8fb9b63c28c84d8c826832af58f176f28020afac611e2c83f220c',
    size: 371501454,
  },
  'macosx-x64': {
    file: `flyway-commandline-${FLYWAY_VERSION}-macosx-x64.tar.gz`,
    sha256: 'd00595f4a8559122b78b225651fd1e4f2d06e4fc3b21b752bcbfa3eb61c81c72',
    size: 357174480,
  },
  'linux-x64': {
    file: `flyway-commandline-${FLYWAY_VERSION}-linux-x64.tar.gz`,
    sha256: 'f803cf630f721446877b0b8ad5cd15742cbc856560f8ec96e415abc3be53d97e',
    size: 377177055,
  },
  'linux-alpine-x64': {
    file: `flyway-commandline-${FLYWAY_VERSION}-linux-alpine-x64.tar.gz`,
    sha256: 'ba0a59425c528524fcc11ec318d2fbd4698a2412e2f37f82f9e93fbd37bf89be',
    size: 376374684,
  },
};

/** Where the archives are: Flyway's GitHub release of FLYWAY_VERSION. */
export const FLYWAY_RELEASE = `https://github.com/flyway/flyway/releases/download/flyway-${FLYWAY_VERSION}`;

/** Whether this Linux has musl's C library (Alpine), not glibc's. */
function musl(): boolean {
  const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined;
  return process.platform === 'linux' && !report?.header?.glibcVersionRuntime;
}

/** This system's archive; Flyway has none for some (Linux on arm64): Docker there. */
export function flywayArchive(platform: string = process.platform, arch: string = process.arch, isMusl = musl()): FlywayArchive {
  const system = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'macosx' : platform;
  // Windows on Arm runs x64 programs, their Java runtime too, through its emulation.
  const key = system === 'linux' && isMusl ? `linux-alpine-${arch}` : system === 'windows' ? 'windows-x64' : `${system}-${arch}`;
  const archive = FLYWAY_ARCHIVES[key];
  if (!archive) {
    throw new CliError(
      `Flyway ${FLYWAY_VERSION} has no download for ${system} ${arch}: use the Docker image there, migrate.runner: docker in unobase.yaml (docs/database/migrations.md)`,
    );
  }
  return archive;
}

/** The cache of FLYWAY_VERSION: the user's cache folder (Windows: LOCALAPPDATA, macOS: Library/Caches, else XDG). */
export function flywayCache(
  platform: string = process.platform,
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): string {
  const base =
    platform === 'win32'
      ? (env['LOCALAPPDATA'] ?? join(home, 'AppData', 'Local'))
      : platform === 'darwin'
        ? join(home, 'Library', 'Caches')
        : (env['XDG_CACHE_HOME'] ?? join(home, '.cache'));
  return join(base, 'unobase', 'flyway', FLYWAY_VERSION);
}

export interface InstallOptions {
  /** The folder of this version (flywayCache()). */
  cache?: string;
  archive?: FlywayArchive;
  /** Where the archive is downloaded from. */
  base?: string;
  log?: (line: string) => void;
  /** The bytes received so far, at each part of the download. */
  progress?: (received: number) => void;
}

/**
 * The download's progress, for `write` (stderr): in a terminal one line, rewritten (`\r`) when the percentage changes;
 * in a log (CI), a line at each 10%.
 */
export function progressLine(write: (text: string) => void, terminal: boolean, total: number): (received: number) => void {
  const mb = Math.round(total / 1048576);
  let shown = -1;
  return (received) => {
    const percent = total > 0 ? Math.min(100, Math.floor((received / total) * 100)) : 100;
    const step = terminal ? percent : Math.floor(percent / 10) * 10;
    if (step === shown || (!terminal && step === 0)) return;
    shown = step;
    write(terminal ? `\r  ${step}% of ${mb} MB${step === 100 ? '\n' : ''}` : `  ${step}% of ${mb} MB\n`);
  };
}

/** The system's tar: it unpacks .tar.gz, and on Windows (its own, System32's) .zip too. */
function tar(): string {
  return process.platform === 'win32' ? join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
}

/**
 * `unobase flyway install`, and `unobase migrate` with migrate.runner: download: Flyway's command line in the cache,
 * downloaded if it isn't there yet. Its executable.
 */
export async function installFlyway(options: InstallOptions = {}): Promise<string> {
  const cache = resolve(options.cache ?? flywayCache());
  const archive = options.archive ?? flywayArchive();
  const log = options.log ?? ((line: string) => console.log(line));
  const executable = join(cache, `flyway-${FLYWAY_VERSION}`, process.platform === 'win32' ? 'flyway.cmd' : 'flyway');
  if (existsSync(executable)) return executable;

  const url = `${options.base ?? FLYWAY_RELEASE}/${archive.file}`;
  // Downloaded and unpacked next to the cache, then moved in: an interrupted install leaves no half of one.
  const work = join(dirname(cache), `.${FLYWAY_VERSION}-${randomUUID()}`);
  mkdirSync(work, { recursive: true });
  try {
    log(`Downloading Flyway ${FLYWAY_VERSION} (${Math.round(archive.size / 1048576)} MB, once for this machine): ${url}`);
    const response = await fetch(url).catch((error: unknown) => {
      throw new CliError(`Flyway's download failed: ${url}: ${error instanceof Error ? error.message : String(error)}`);
    });
    if (!response.ok || !response.body) throw new CliError(`Flyway's download failed: ${url}: ${response.status} ${response.statusText}`);
    const file = join(work, archive.file);
    const hash = createHash('sha256');
    let received = 0;
    options.progress?.(0);
    const hashing = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        hash.update(chunk);
        received += chunk.length;
        options.progress?.(received);
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), hashing, createWriteStream(file));
    const sha256 = hash.digest('hex');
    if (sha256 !== archive.sha256) {
      throw new CliError(`Flyway's download is not the expected file: ${url}: sha256 ${sha256}, expected ${archive.sha256}`);
    }
    const out = join(work, 'out');
    mkdirSync(out);
    const result = spawnSync(tar(), ['-xf', file, '-C', out], { encoding: 'utf8' });
    if (result.status !== 0) throw new CliError(`Flyway's archive couldn't be unpacked (${tar()}): ${result.error?.message ?? result.stderr}`);
    // Moved in, in one step. It fails when the folder is there: another install (a project migrating at the same
    // time) finished first, and its copy is kept, never replaced under a running Flyway; or a folder without Flyway in
    // it (an interrupted copy, by hand), which is replaced.
    try {
      renameSync(out, cache);
    } catch (error) {
      if (!existsSync(executable)) {
        if (!existsSync(cache)) throw error;
        rmSync(cache, { recursive: true, force: true });
        renameSync(out, cache);
      }
    }
    log(`Flyway ${FLYWAY_VERSION}: ${executable}`);
    return executable;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
