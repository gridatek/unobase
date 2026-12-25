/**
 * The Flyway command line the CLI downloads (docs/database/migrations.md, "migrate.runner"): the open-source release
 * from Flyway's GitHub (Apache 2.0, the same Flyway as the flyway/flyway image), the archive of this system with its
 * own Java runtime, checked by its sha256, kept once per machine in the user's cache folder for every project.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { DOCS } from '@unobase/core/settings';

import { CliError } from './project.ts';

/** The Flyway of the CLI: the same version as the image of compose.yaml (a test checks). */
export const FLYWAY_VERSION = '13.15.0';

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
    sha256: '9c3be981eb907d3bb8e47f9391bc224ec8200a5ee5f1c8f9e1353f6cf9fdc524',
    size: 375235943,
  },
  'macosx-arm64': {
    file: `flyway-commandline-${FLYWAY_VERSION}-macosx-arm64.tar.gz`,
    sha256: 'd5d2b7818084499732f03d1923c4a4224e9b9c53cefb52d7d741932603ccd230',
    size: 373149655,
  },
  'macosx-x64': {
    file: `flyway-commandline-${FLYWAY_VERSION}-macosx-x64.tar.gz`,
    sha256: 'ed885e49891c16f6765df11ad4b44bbe5660d6c22342f158ad9f7f801025296d',
    size: 358825484,
  },
  'linux-x64': {
    file: `flyway-commandline-${FLYWAY_VERSION}-linux-x64.tar.gz`,
    sha256: 'e28c2663a5931f6177433593523101a9f56f93abf43b69a4e5b15ecb6ac07444',
    size: 378835526,
  },
  'linux-alpine-x64': {
    file: `flyway-commandline-${FLYWAY_VERSION}-linux-alpine-x64.tar.gz`,
    sha256: '3e33d922a2c9555405a4f3afc9a9f67f954b6160ce7c22794829429bbd76bd0a',
    size: 378033469,
  },
};

/** Where the archives are: Flyway's GitHub release of FLYWAY_VERSION. */
const FLYWAY_RELEASE = `https://github.com/flyway/flyway/releases/download/flyway-${FLYWAY_VERSION}`;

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
      `Flyway ${FLYWAY_VERSION} has no download for ${system} ${arch}: use the Docker image there, migrate.runner: docker in unobase.yaml (${DOCS}/database/migrations.md)`,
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

/** Why a download failed: fetch keeps it in the cause (no such host, a refused connection, a certificate). */
function reason(error: unknown): string {
  const { message, cause } = error as Error & { cause?: Error & { code?: string } };
  const why = cause && (cause.message || cause.code);
  return why ? `${message} (${why})` : message;
}

/** Removes what interrupted installs left next to the cache (Ctrl+C): those whose process has ended. */
function removeInterrupted(folder: string): void {
  if (!existsSync(folder)) return;
  for (const name of readdirSync(folder)) {
    const pid = /^\.[\d.]+-(\d+)-/.exec(name)?.[1];
    if (!pid) continue;
    try {
      process.kill(Number(pid), 0);
    } catch (e) {
      // EPERM: it runs, as another user's.
      if ((e as NodeJS.ErrnoException).code === 'ESRCH') rmSync(join(folder, name), { recursive: true, force: true });
    }
  }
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
  removeInterrupted(dirname(cache));
  const work = join(dirname(cache), `.${FLYWAY_VERSION}-${process.pid}-${randomUUID()}`);
  mkdirSync(work, { recursive: true });
  try {
    log(`Downloading Flyway ${FLYWAY_VERSION} (${Math.round(archive.size / 1048576)} MB, once for this machine): ${url}`);
    const response = await fetch(url).catch((error: unknown) => {
      throw new CliError(`Flyway's download failed: ${url}: ${reason(error)}`);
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
    await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), hashing, createWriteStream(file)).catch((error: unknown) => {
      throw new CliError(`Flyway's download failed after ${Math.round(received / 1048576)} MB: ${url}: ${reason(error)}`);
    });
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
