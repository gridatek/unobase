/**
 * What the commands check before they use a project's services (docs/get-started/cli.md, "Running a project"): Docker runs,
 * the project's name is only this folder's on this machine, and its ports are free. Docker's own errors don't say what
 * to do.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

import { readConfig, urlPort } from './config.ts';
import { portsInUse } from './ports.ts';
import { CliError, inFolder, localFile, type Project, sameFolder } from './project.ts';

/** On the database's volume: the Unobase folder it was made for. Docker Compose only knows the project's name. */
const FOLDER = 'dev.unobase.folder';

/** The labels Docker Compose finds the volume by, as if it had made it. */
const volumeLabels = (project: Project) => [
  `com.docker.compose.project=${project.name}`,
  'com.docker.compose.volume=postgres-data',
];

/** Docker isn't there, or doesn't run. */
export class NoDockerError extends CliError {}

/** What a Docker command prints. */
function docker(...args: string[]): string {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
    throw new NoDockerError('docker is not installed, or not on the PATH (unobase runs the services with Docker Compose)');
  }
  if (result.error || result.status !== 0) {
    throw new NoDockerError(
      `Docker isn't running, or doesn't answer: start it (Docker Desktop, or the docker service), then run this again. ` +
        `It says: ${result.error?.message ?? result.stderr.trim()}`,
    );
  }
  return result.stdout.trim();
}

/**
 * Refuses a project whose name another folder has: Docker Compose would take the other's services and database for this
 * one's, and `db-reset` would delete them. A folder that was moved, renamed or deleted has it no more.
 */
export function checkName(project: Project): void {
  const filters = volumeLabels(project).flatMap((label) => ['--filter', `label=${label}`]);
  const folder = docker('volume', 'ls', ...filters, '--format', `{{.Label "${FOLDER}"}}`);
  if (!folder || !existsSync(folder) || sameFolder(folder, project.unobase)) return;
  try {
    if (readConfig(folder).project !== project.name) return;
  } catch {
    return; // no project anymore
  }
  throw new CliError(
    `${project.name} is the name of another project on this machine, ${folder}: they would share its services and its ` +
      `database. Give this one another name (project: in ${inFolder(project, project.config.file)}), and ports of its ` +
      `own (${localFile(project)}).`,
  );
}

/** Before `up` starts them: the database's volume, with its folder. */
export function createVolume(project: Project): void {
  const labels = [...volumeLabels(project), `${FOLDER}=${project.unobase}`].flatMap((label) => ['--label', label]);
  // One that is there stays as it is.
  docker('volume', 'create', ...labels, `${project.name}_postgres-data`);
}

/**
 * How long a port that nothing in Docker has is waited for, in milliseconds. Docker Desktop lets go of a port up to 0.6
 * seconds after the service that had it: without this, `up` right after `db-reset` is refused.
 */
const PORT_WAIT = 3000;

/** Refuses the ports another program or another project's services have, each with its setting. */
export function checkPorts(project: Project, ports: number[]): void {
  const label = (name: string) => `{{.Label "com.docker.compose.project${name}"}}`;
  const holders = new Map<number, { name: string; folder: string }>();
  for (const line of docker('ps', '--format', [label(''), label('.working_dir'), '{{.Ports}}'].join('\t')).split('\n')) {
    const [name = '', folder = '', published = ''] = line.split('\t');
    for (const [, first, last] of published.matchAll(/:(\d+)(?:-(\d+))?->/g)) {
      for (let port = Number(first); port <= Number(last ?? first); port++) holders.set(port, { name, folder });
    }
  }
  const others = new Set(portsInUse(ports.filter((port) => !holders.has(port)), PORT_WAIT));
  const taken = new Map<string, string[]>();
  const stop = new Set<string>();
  for (const port of [...ports].sort((a, b) => a - b)) {
    const holder = holders.get(port);
    if (holder ? holder.name === project.name : !others.has(port)) continue;
    let by = 'another program';
    if (holder) by = holder.name ? `${holder.name}'s services (${holder.folder})` : 'a Docker container';
    if (holder?.name) stop.add(`docker compose -p ${holder.name} down`);
    const settings = Object.keys(project.env).filter((key) => [Number(project.env[key]), urlPort(project.env[key])].includes(port));
    taken.set(by, [...(taken.get(by) ?? []), settings.length > 0 ? `${port} (${settings.join(', ')})` : `${port}`]);
  }
  if (taken.size === 0) return;
  throw new CliError(
    `ports in use on this machine:\n${[...taken].map(([by, list]) => `  by ${by}: ${list.join(', ')}\n`).join('')}` +
      `Stop what has them${stop.size > 0 ? ` (${[...stop].join('; ')})` : ''}, or change them in ${localFile(project)}.`,
  );
}
