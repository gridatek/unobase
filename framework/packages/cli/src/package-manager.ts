/**
 * The builder's package manager (docs/cli.md, "Package managers"): the one that ran `unobase create`, written in the
 * project's package.json (`packageManager`), read back by the other commands. It decides the files a standalone project
 * gets (pnpm: pnpm-workspace.yaml; Yarn: .yarnrc.yml; Bun: its catalog in package.json) and the commands it is told to
 * run. npm, pnpm, Yarn (2 and later: Yarn 1 has no dlx) and Bun are supported; another one (Yarn 1) gets npm's
 * project, and is told so. Bun is the package manager only: Node runs the backend and the unobase command.
 *
 * The commands themselves (install, exec, dlx…) come from package-manager-detector.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { resolveCommand } from 'package-manager-detector/commands';

import { CliError } from './project.ts';

export const PACKAGE_MANAGERS = ['npm', 'pnpm', 'yarn', 'bun'] as const;
export type PackageManagerName = (typeof PACKAGE_MANAGERS)[number];

export interface PackageManager {
  name: PackageManagerName;
  /** Its version, when known (from the user agent, or the project's `packageManager`). */
  version?: string;
}

export const NPM: PackageManager = { name: 'npm' };

/**
 * The version when the project's is unknown (created through npx with --package-manager): the latest tested. pnpm's,
 * Yarn's (Berry) and Bun's.
 */
export const DEFAULT_VERSIONS = { pnpm: '12.26.0', yarn: '4.19.0', bun: '1.4.5' } as const;

/** The version a project's package.json uses: the one known, else the latest tested. */
export function versionOf(name: keyof typeof DEFAULT_VERSIONS, version?: string): string {
  return version && /^\d+\.\d+\.\d+$/.test(version) ? version : DEFAULT_VERSIONS[name];
}

/** `name/version` from a user agent (`pnpm/10.15.0 npm/? node/v26.5.0 linux x64`), or `name@version`. */
function parse(value: string | undefined, separator: '/' | '@'): { name: string; version?: string } | null {
  const match = value?.trim().match(new RegExp(`^([a-z]+)${separator}(\\d[^\\s+]*)?`));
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
 * The package manager that runs this command: npm, pnpm (`pnpm dlx`), Yarn (`yarn dlx`), Bun (`bunx`), or another one, which gets npm
 * (and `unsupported` says which). From npm_config_user_agent, which every package manager sets.
 */
export function runningPackageManager(env: NodeJS.ProcessEnv = process.env): PackageManager & { unsupported?: string } {
  const agent = parse(env['npm_config_user_agent'], '/');
  if (!agent) return NPM;
  return (
    known(agent.name, agent.version) ?? {
      ...NPM,
      unsupported: agent.name === 'yarn' ? `Yarn ${agent.version ?? '1'} (Yarn 2 and later are)` : agent.name,
    }
  );
}

/** `--package-manager npm|pnpm|yarn|bun`, checked. */
export function packageManagerOption(value: string): PackageManager {
  if (!(PACKAGE_MANAGERS as readonly string[]).includes(value)) {
    throw new CliError(`--package-manager must be one of ${PACKAGE_MANAGERS.join(', ')}: ${value}`);
  }
  return { name: value as PackageManagerName };
}

/**
 * A project's package manager: its package.json's `packageManager` (`pnpm@10.15.0`, `yarn@4.19.0`, `bun@1.4.5`), else
 * its files, else npm.
 */
export function projectPackageManager(dir: string): PackageManager {
  const file = join(dir, 'package.json');
  if (existsSync(file)) {
    const field = (JSON.parse(readFileSync(file, 'utf8')) as { packageManager?: string }).packageManager;
    const declared = parse(field, '@');
    const pm = declared && known(declared.name, declared.version);
    if (pm) return pm;
  }
  if (existsSync(join(dir, 'pnpm-lock.yaml')) || existsSync(join(dir, 'pnpm-workspace.yaml'))) return { name: 'pnpm' };
  if (existsSync(join(dir, '.yarnrc.yml'))) return { name: 'yarn' };
  if (existsSync(join(dir, 'bun.lock')) || existsSync(join(dir, 'bun.lockb'))) return { name: 'bun' };
  return NPM;
}

type CommandName = 'install' | 'frozen' | 'execute' | 'execute-local' | 'run' | 'add';

/**
 * A command line for this package manager: `install` is `pnpm install`, `execute-local` (a project's bin) `pnpm exec`,
 * `execute` (a package from npm) `pnpm dlx`. Yarn is Yarn 2 and later; Bun's are `bun install`, `bun x`.
 */
export function command(pm: PackageManager, name: CommandName, args: string[] = []): string {
  const resolved = resolveCommand(pm.name === 'yarn' ? 'yarn@berry' : pm.name, name, args);
  if (!resolved) throw new Error(`${pm.name} has no ${name} command`);
  // install reads better spelled out (the library says `npm i`, `pnpm i`), as the docs do.
  const words = [resolved.command, ...resolved.args];
  if (words[1] === 'i') words[1] = 'install';
  return words.join(' ');
}

/** The `unobase` command of a project: `npx unobase`, `pnpm exec unobase`, `yarn exec unobase`, `bun x unobase`. */
export const unobaseCommand = (pm: PackageManager) => command(pm, 'execute-local', ['unobase']);
