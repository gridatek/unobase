/**
 * The builder's package manager (docs/get-started/cli.md, "Package managers"), read from their repository: its package.json's
 * `packageManager`, else its lockfile. npm, pnpm, Yarn (2 and later) and Bun. It only spells the commands the CLI
 * prints or runs (`npx unobase`, `bun x unobase`, `pnpm dlx`…), which come from package-manager-detector.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { resolveCommand } from 'package-manager-detector/commands';

import { CliError } from './errors.ts';

const PACKAGE_MANAGERS = ['npm', 'pnpm', 'yarn', 'bun'] as const;
type PackageManagerName = (typeof PACKAGE_MANAGERS)[number];

export interface PackageManager {
  name: PackageManagerName;
  /** Its version, when known (from the user agent, or the project's `packageManager`). */
  version?: string;
}

const NPM: PackageManager = { name: 'npm' };

interface Package {
  name?: string;
  version?: string;
  packageManager?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

/** The package.json of `dir`; null if none. Windows PowerShell starts the files it writes with a byte order mark. */
export function readPackage(dir: string): Package | null {
  const file = join(dir, 'package.json');
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\ufeff/, '')) as Package;
  } catch (e) {
    throw new CliError(`${file} isn't valid JSON: ${(e as Error).message}`);
  }
}

/** `name@version`, as package.json's `packageManager` has it (`pnpm@10.15.0`). */
function parse(value: string | undefined): { name: string; version?: string } | null {
  const match = value?.trim().match(/^([a-z]+)@(\d[^\s+]*)?/);
  return match ? { name: match[1]!, ...(match[2] ? { version: match[2] } : {}) } : null;
}

/** npm, pnpm, Yarn 2+ or Bun, with its version; Yarn 1 (classic) is not supported. */
function known(name: string, version?: string): PackageManager | null {
  if (name === 'npm') return NPM;
  if (name === 'pnpm') return { name: 'pnpm', ...(version ? { version } : {}) };
  if (name === 'yarn' && !version?.startsWith('1.')) return { name: 'yarn', ...(version ? { version } : {}) };
  if (name === 'bun') return { name: 'bun', ...(version ? { version } : {}) };
  return null;
}

/**
 * A project's package manager: its package.json's `packageManager` (`pnpm@10.15.0`, `yarn@4.19.0`, `bun@1.4.5`), else
 * its files, else npm.
 */
export function projectPackageManager(dir: string): PackageManager {
  // In a monorepo, the workspace's root says it: the folder itself, then each one above.
  for (let current = resolve(dir); ; current = dirname(current)) {
    const found = declaredIn(current);
    if (found) return found;
    if (dirname(current) === current) return NPM;
  }
}

/** The package manager `dir` declares (`packageManager`) or locks with; null if none. */
function declaredIn(dir: string): PackageManager | null {
  const declared = parse(readPackage(dir)?.packageManager);
  // One it declares but isn't supported (Yarn 1): npm's commands, not a folder above's.
  if (declared) return known(declared.name, declared.version) ?? NPM;
  if (existsSync(join(dir, 'pnpm-lock.yaml')) || existsSync(join(dir, 'pnpm-workspace.yaml'))) return { name: 'pnpm' };
  if (existsSync(join(dir, '.yarnrc.yml')) || existsSync(join(dir, 'yarn.lock'))) return { name: 'yarn' };
  if (existsSync(join(dir, 'bun.lock')) || existsSync(join(dir, 'bun.lockb'))) return { name: 'bun' };
  if (existsSync(join(dir, 'package-lock.json'))) return NPM;
  return null;
}

type CommandName = 'install' | 'frozen' | 'execute-local' | 'run' | 'add';

/**
 * A command line for this package manager: `install` is `pnpm install`, `execute-local` (a project's bin) `pnpm exec`.
 * Yarn is Yarn 2 and later; Bun's are `bun install`, `bun x`.
 */
export function command(pm: PackageManager, name: CommandName, args: string[] = []): string {
  const resolved = resolveCommand(pm.name === 'yarn' ? 'yarn@berry' : pm.name, name, args);
  if (!resolved) throw new Error(`${pm.name} has no ${name} command`);
  // install reads better spelled out (the library says `npm i`, `pnpm i`), as the docs do.
  const words = [resolved.command, ...resolved.args];
  if (words[1] === 'i') words[1] = 'install';
  return words.join(' ');
}

/**
 * The `unobase` command of a project: `npx unobase`, `yarn exec unobase`, `bun x unobase`. With pnpm, `npx unobase`
 * too: `pnpm exec` runs its command in the package's folder, not in the Unobase folder where the commands run; npx
 * keeps the folder and finds the CLI pnpm installed.
 */
export const unobaseCommand = (pm: PackageManager) =>
  pm.name === 'pnpm' ? command({ name: 'npm' }, 'execute-local', ['unobase']) : command(pm, 'execute-local', ['unobase']);
