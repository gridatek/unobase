/**
 * The builder's package manager (docs/cli.md, "Package managers"): the one that ran `unobase create`, written in the
 * project's package.json (`packageManager`), read back by the other commands. It decides the files a standalone project
 * gets (pnpm: pnpm-workspace.yaml, its lockfile in the image) and the commands it is told to run. npm and pnpm are
 * supported; another one (yarn, bun) gets npm's project, and is told so.
 *
 * The commands themselves (install, exec, dlx…) come from package-manager-detector.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { resolveCommand } from 'package-manager-detector/commands';

import { CliError } from './project.ts';

export const PACKAGE_MANAGERS = ['npm', 'pnpm'] as const;
export type PackageManagerName = (typeof PACKAGE_MANAGERS)[number];

export interface PackageManager {
  name: PackageManagerName;
  /** Its version, when known (from the user agent, or the project's `packageManager`): pnpm's, for the image. */
  version?: string;
}

export const NPM: PackageManager = { name: 'npm' };

/** pnpm's version when the project's is unknown (created through npx with --package-manager pnpm): the latest tested. */
export const PNPM_VERSION = '12.26.0';

/** `name/version` from a user agent (`pnpm/10.15.0 npm/? node/v26.5.0 linux x64`), or `name@version`. */
function parse(value: string | undefined, separator: '/' | '@'): { name: string; version?: string } | null {
  const match = value?.trim().match(new RegExp(`^([a-z]+)${separator}(\\d[^\\s+]*)?`));
  return match ? { name: match[1]!, ...(match[2] ? { version: match[2] } : {}) } : null;
}

/**
 * The package manager that runs this command: npm, pnpm (`pnpm dlx`, `pnpm exec`), or another one, which gets npm (and
 * `unsupported` says which). From npm_config_user_agent, which every package manager sets.
 */
export function runningPackageManager(env: NodeJS.ProcessEnv = process.env): PackageManager & { unsupported?: string } {
  const agent = parse(env['npm_config_user_agent'], '/');
  if (!agent || agent.name === 'npm') return NPM;
  if (agent.name === 'pnpm') return { name: 'pnpm', ...(agent.version ? { version: agent.version } : {}) };
  return { ...NPM, unsupported: agent.name };
}

/** `--package-manager npm|pnpm`, checked. */
export function packageManagerOption(value: string): PackageManager {
  if (!(PACKAGE_MANAGERS as readonly string[]).includes(value)) {
    throw new CliError(`--package-manager must be one of ${PACKAGE_MANAGERS.join(', ')}: ${value}`);
  }
  return { name: value as PackageManagerName };
}

/**
 * A project's package manager: its package.json's `packageManager` (`pnpm@10.15.0`), else its lockfile, else npm.
 */
export function projectPackageManager(dir: string): PackageManager {
  const file = join(dir, 'package.json');
  if (existsSync(file)) {
    const field = (JSON.parse(readFileSync(file, 'utf8')) as { packageManager?: string }).packageManager;
    const declared = parse(field, '@');
    if (declared?.name === 'pnpm') return { name: 'pnpm', ...(declared.version ? { version: declared.version } : {}) };
    if (declared?.name === 'npm') return NPM;
  }
  if (existsSync(join(dir, 'pnpm-lock.yaml')) || existsSync(join(dir, 'pnpm-workspace.yaml'))) return { name: 'pnpm' };
  return NPM;
}

type CommandName = 'install' | 'frozen' | 'execute' | 'execute-local' | 'run' | 'add';

/** A command line for this package manager: `install` is `pnpm install`, `execute-local` (a project's bin) `pnpm exec`. */
export function command(pm: PackageManager, name: CommandName, args: string[] = []): string {
  const resolved = resolveCommand(pm.name, name, args);
  if (!resolved) throw new Error(`${pm.name} has no ${name} command`);
  // install reads better spelled out (the library says `npm i`, `pnpm i`), as the docs do.
  const words = [resolved.command, ...resolved.args];
  if (words[1] === 'i') words[1] = 'install';
  return words.join(' ');
}

/** The `unobase` command of a project: `npx unobase`, `pnpm exec unobase`. */
export const unobaseCommand = (pm: PackageManager) => command(pm, 'execute-local', ['unobase']);
