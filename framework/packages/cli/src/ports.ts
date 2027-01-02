/**
 * A project's ports on this machine (docs/get-started/configuration.md, "Ports"): written one by one in its local environment,
 * unobase-local.yaml (its apps', the database's, the services'), and changed there by the
 * developer. `unobase init` chooses them, once: a free run of ports from a block of 100 (e.g. 10300-10307), or the
 * one --base-port gives (its first port).
 *
 * A block is free when no other project of the repository (or of the monorepo around it: Nx, Turborepo, workspaces)
 * uses one of its ports, and none is in use on this machine.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { readProjectFile } from '@unobase/core/settings';

import { CONFIG_FILES, localSettings, urlPort } from './config.ts';
import { CliError } from './errors.ts';

export const FIRST_BLOCK = 10100;
const LAST_BLOCK = 65400;

/** The ports of a block the project's apps and services listen on: frontend +0 … Keycloak +7. */
const BLOCK_PORTS = 8;

/** Which of these ports something listens on now. */
export type PortsInUse = (ports: number[]) => number[];

/**
 * The ports of this list something listens on, on this machine: each is tried, in a short Node process (so the CLI
 * stays synchronous), on every address, then on this machine's own: Windows lets both be taken. Docker's published
 * ports count, running or not yet stopped. `wait`: those in use are tried again for that long, in milliseconds, before
 * they are given.
 */
export function portsInUse(ports: number[], wait = 0): number[] {
  const script = `
    import { createServer } from 'node:net';
    const [wait, ...ports] = process.argv.slice(1).map(Number);
    const until = performance.now() + wait;
    const taken = (port, address) => new Promise((done) => {
      const server = createServer();
      server.once('error', (e) => done(e.code !== 'EADDRNOTAVAIL'));
      server.listen(port, address, () => server.close(() => done(false)));
    });
    const inUse = async (ports) => {
      const busy = [];
      for (const port of ports) {
        if (await taken(port) || await taken(port, '127.0.0.1') || await taken(port, '::1')) busy.push(port);
      }
      return busy;
    };
    let busy = await inUse(ports);
    while (busy.length > 0 && performance.now() < until) {
      await new Promise((done) => setTimeout(done, Math.min(100, until - performance.now())));
      // Another port may have been taken while we waited.
      busy = await inUse(ports);
    }
    console.log(JSON.stringify(busy));`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script, String(wait), ...ports.map(String)], {
    encoding: 'utf8',
  });
  if (run.status !== 0) return [];
  return JSON.parse(run.stdout.trim() || '[]') as number[];
}

/** A block as given by its base port (`--base-port 10700`): a multiple of 100, from 10100 to 65400. */
export function parseBlock(value: string): number {
  const block = Number(value);
  if (!/^\d+$/.test(value) || block % 100 !== 0 || block < FIRST_BLOCK || block > LAST_BLOCK) {
    throw new CliError(
      `--base-port: ${value} can't start a port block: a multiple of 100, from ${FIRST_BLOCK} to ${LAST_BLOCK}.`,
    );
  }
  return block;
}

/** The ports a project uses on this machine: its apps' (their addresses here, the port the backend listens on), and its services'. */
export function projectPorts(settings: Record<string, string>): number[] {
  const ports = [urlPort(settings['storage.s3.endpoint'])];
  for (const [key, value] of Object.entries(settings)) {
    if (/^apps\.[^.]+\.url$/.test(key) && isLocal(value)) ports.push(urlPort(value));
    if (/^apps\.[^.]+\.port$/.test(key)) ports.push(Number(value));
  }
  for (const variable of [
    'db.port',
    'services.s3-console',
    'services.mailpit',
    // Mailpit's, never email.smtp.port: that one can be a real server's.
    'services.mailpit-smtp',
    'services.keycloak',
  ]) {
    ports.push(settings[variable] ? Number(settings[variable]) : undefined);
  }
  return [...new Set(ports.filter((port): port is number => port !== undefined && port > 0))];
}

/** Whether an app's address is on this machine: another's (a deployed one) takes no port here. */
const isLocal = (url: string): boolean => URL.canParse(url) && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(url).hostname);

/** The ports of the projects in `projectsDir` (the repository's projects/), but `except`'s: port → its folder. */
export function repositoryPorts(projectsDir: string, except?: string): Map<number, string> {
  const taken = new Map<number, string>();
  if (!existsSync(projectsDir)) return taken;
  for (const entry of readdirSync(projectsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(projectsDir, entry.name);
    if (except && resolve(dir) === resolve(except)) continue;
    for (const folder of readdirSync(dir, { withFileTypes: true })) {
      if (!folder.isDirectory()) continue;
      const file = CONFIG_FILES.map((name) => join(dir, folder.name, name)).find((f) => existsSync(f));
      if (!file) continue;
      try {
        for (const port of projectPorts(localSettings(readProjectFile(file), {}))) {
          taken.set(port, `projects/${entry.name}`);
        }
      } catch {
        // Not readable: its own commands say why.
      }
    }
  }
  return taken;
}

/**
 * The monorepo around `dir`: the nearest folder above it with nx.json, turbo.json, pnpm-workspace.yaml, or a
 * package.json with workspaces; null if none.
 */
export function monorepoRoot(dir: string): string | null {
  for (let current = dirname(resolve(dir)); ; current = dirname(current)) {
    if (['nx.json', 'turbo.json', 'pnpm-workspace.yaml'].some((name) => existsSync(join(current, name))))
      return current;
    const pkg = join(current, 'package.json');
    if (existsSync(pkg)) {
      try {
        if ((JSON.parse(readFileSync(pkg, 'utf8')) as { workspaces?: unknown }).workspaces) return current;
      } catch {
        // Not JSON: not a workspace's.
      }
    }
    if (dirname(current) === current) return null;
  }
}

/**
 * The ports of the Unobase projects in the monorepo `root`: each folder with a unobase.yaml (six levels down at most;
 * not node_modules, nor hidden folders). Port → the project's folder, from the root.
 */
export function monorepoPorts(root: string): Map<number, string> {
  const taken = new Map<number, string>();
  const visit = (dir: string, depth: number) => {
    const file = CONFIG_FILES.map((name) => join(dir, name)).find((f) => existsSync(f));
    if (file) {
      try {
        const project = relative(root, dirname(dir)).replaceAll('\\', '/') || '.';
        for (const port of projectPorts(localSettings(readProjectFile(file), {}))) taken.set(port, project);
      } catch {
        // Not readable: its own commands say why.
      }
      return;
    }
    if (depth === 0) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
        visit(join(dir, entry.name), depth - 1);
      }
    }
  };
  visit(root, 6);
  return taken;
}

/** Why this block can't be the project's, or null: a port another project has, or one in use now. */
function problem(block: number, taken: Map<number, string>, inUse: PortsInUse): string | null {
  const ports = Array.from({ length: BLOCK_PORTS }, (_, i) => block + i);
  const other = ports.find((port) => taken.has(port));
  if (other !== undefined) return `${taken.get(other)} has ${other}`;
  const busy = inUse(ports);
  return busy.length > 0 ? `in use on this machine: ${busy.join(', ')}` : null;
}

/** Checks a block the developer chose: a CliError saying why it can't be. */
export function checkBlock(block: number, taken: Map<number, string>, inUse: PortsInUse = portsInUse): void {
  const why = problem(block, taken, inUse);
  if (why) throw new CliError(`ports ${block}-${block + 99}: ${why}. Choose another block.`);
}

/** The first free block after `after` (the block of the repository's highest port; for a project of its own, none). */
export function freeBlock(
  taken: Map<number, string>,
  inUse: PortsInUse = portsInUse,
  after = FIRST_BLOCK - 100,
): number {
  for (let block = after + 100; block <= LAST_BLOCK; block += 100) {
    if (!problem(block, taken, inUse)) return block;
  }
  throw new CliError(`No free port block after ${after}: choose one with --base-port <port>.`);
}

/** In the repository: refuses two projects with a port in common (each command, for the project it runs on). */
export function checkRepositoryPorts(projectDir: string, ports: number[], projectsDir: string, place: string): void {
  const taken = repositoryPorts(projectsDir, projectDir);
  const clashes = ports.filter((port) => taken.has(port));
  if (clashes.length > 0) {
    throw new CliError(
      `ports ${clashes.join(', ')}: ${taken.get(clashes[0]!)} has them too, so they clash. Change them in ${place}.`,
    );
  }
}
