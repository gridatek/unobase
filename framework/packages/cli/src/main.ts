#!/usr/bin/env node
/**
 * The unobase command (docs/get-started/cli.md). Run it in the project's Unobase folder, the one with unobase.yaml.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { DOCS } from '@unobase/core/settings';

import { createFile, type FileKind } from './files.ts';
import { flywayArchive, installFlyway, progressLine } from './flyway.ts';
import { backendConfig } from './backend-config.ts';
import { build } from './build.ts';
import { frontendConfig } from './frontend-config.ts';
import { init } from './init.ts';
import { mcp } from './mcp.ts';
import { command as pmCommand, projectPackageManager, readPackage, unobaseCommand } from './package-manager.ts';
import { CliError, findProject, typedFolder, workspaceRoot } from './project.ts';
import { port } from './template.ts';

import { pull } from './pull.ts';
import { composeAny, dbReset, down, configReport, migrate, up } from './tasks.ts';
import { types } from './types.ts';

const USAGE = `Usage: unobase <command> [options]

Start in an empty unobase/ folder in your repository (mkdir unobase, then cd unobase):
  init [--name <name>] [--base-port <port>]
                        In this folder, empty: unobase.yaml (the configuration), unobase-local.yaml (this machine's,
                        with free ports, or --base-port <port>, e.g. 10700) and db/ (the SQL). The backend and the
                        frontend are yours: the backend uses the @unobase packages
                        (${DOCS}/get-started/backend.md).

Run a project (in its Unobase folder, the one with unobase.yaml: cd unobase):
  up                    Start PostgreSQL, storage and Mailpit on this machine, then migrate its database (your backend
                        runs on its own)
  migrate               Apply the framework's SQL, then unobase/db/, to the database (after changing a SQL file),
                        at UB_ENV's database (default local), with Flyway as migrate.runner says: download (its
                        command line, downloaded once for this machine) or docker (its image: Linux on arm64)
  pull --env <name>     Replace this machine's database with a copy of an environment's (production), without its
                        personal data: what takes its place is in unobase.yaml's pull. It only reads there, and asks
                        first
  types [--check]       Write the project's TypeScript types, the same for the frontend and the backend: tables,
                        views, enums and SQL functions (unobase.yaml's types.out, or --out <file.ts>)
  config [--env <name>] [--format text|json]
                        An environment's settings (default local), from unobase.yaml, and the variables its
                        backend and its migrations run with; what they require must be there
  backend-config [--env <name>]
                        Write config.yaml with the environment's settings and email templates, including HTML.
                        Defaults to local and keeps \${…} for the backend to resolve at startup.
  build                 Check templates and copy emails/translations/ to each backend config-dir.
  frontend-config [--env <name>]
                        Write each frontend's config.json in its app's config-dir: an environment's backendUrl,
                        storageUrl (default local)
  down                  Stop everything; the data stays
  db-reset              Stop everything and delete the data: the database and the uploaded files
  mcp [<folder>]        For your AI assistant, which starts it: Unobase's docs, and the local database, only to read
                        (<folder>: the Unobase folder, when it starts in another one)
  compose <arguments>   Any Docker Compose command on the project's services: the framework's compose.yaml, then
                        unobase/compose.yaml's (e.g. unobase compose logs postgres)

Flyway's command line (migrate.runner: download, ${DOCS}/database/migrations.md), anywhere:
  flyway install        Download it now, once for this machine, in the user's cache folder (CI caches, offline
                        work); unobase migrate downloads it when it isn't there yet

Create a SQL file with the next number:
  new migration <name>  unobase/db/migrations/V<next>__<name>.sql (tables, their RLS policies, data production needs)
  new function <name>   unobase/db/functions/R__2_<next>_<name>.sql
  new seed <name> [--env shared|local|staging|<your own>]
                        unobase/db/seeds/<env>/R__3 or 4_<next>_<name>.sql (default: shared; never production)

This command itself: help, --version
`;

/** Each command's options, and whether it takes arguments (checked by the command itself). */
const COMMANDS: Record<string, { options?: string[]; arguments?: true }> = {
  init: { options: ['name', 'base-port'], arguments: true },
  up: {},
  migrate: {},
  pull: { options: ['env'] },
  types: { options: ['out', 'check'] },
  config: { options: ['env', 'format'] },
  'backend-config': { options: ['env'] },
  build: {},
  'frontend-config': { options: ['env'] },
  down: {},
  'db-reset': {},
  mcp: { arguments: true },
  flyway: { arguments: true },
  new: { options: ['env'], arguments: true },
};

/** Refuses what the command would ignore: `migrate --env staging` would migrate this machine's database. */
function checkArguments(command: string, options: string[], rest: string[]): void {
  const known = COMMANDS[command];
  if (!known) throw new CliError(`Unknown command: ${command}. Run unobase help.`);
  const extra = options.find((name) => !known.options?.includes(name));
  if (extra === 'env') {
    throw new CliError(
      `unobase ${command} has no --env` +
        (command === 'migrate' ? ": the UB_ENV variable names the environment, e.g. UB_ENV=staging" : ': it is for this machine only'),
    );
  }
  if (extra) throw new CliError(`unobase ${command} has no --${extra}. Run unobase help.`);
  if (rest.length > 0 && !known.arguments) throw new CliError(`unobase ${command} takes no argument: ${rest.join(' ')}`);
}

/** Whether `dir` is in an Nx workspace (nx.json at or above it) that doesn't register @unobase/nx yet. */
function nxWithoutPlugin(dir: string): boolean {
  for (let current = resolve(dir); ; current = dirname(current)) {
    const file = join(current, 'nx.json');
    // As text: it may have comments.
    if (existsSync(file)) return !readFileSync(file, 'utf8').includes('"@unobase/nx"');
    if (dirname(current) === current) return false;
  }
}

/** Whether a package.json at or above `dir` (a monorepo's root) has @unobase/cli, as a dependency or a dev dependency. */
function hasCli(dir: string): boolean {
  for (let current = resolve(dir); ; current = dirname(current)) {
    const pkg = readPackage(current);
    if (pkg?.dependencies?.['@unobase/cli'] ?? pkg?.devDependencies?.['@unobase/cli']) return true;
    if (dirname(current) === current) return false;
  }
}

async function main(argv: string[]): Promise<number> {
  // unobase compose <arguments>: Docker Compose's own arguments, passed as they are.
  if (argv[0] === 'compose') return composeAny(findProject(process.cwd()), argv.slice(1));
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: 'string', multiple: true },
      name: { type: 'string' },
      check: { type: 'boolean' },
      env: { type: 'string' },
      format: { type: 'string' },
      'base-port': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  const [command, ...rest] = positionals;
  if (values.version) {
    console.log(readPackage(join(import.meta.dirname, '..'))?.version);
    return 0;
  }
  if (values.help || command === undefined || command === 'help') {
    console.log(USAGE);
    return 0;
  }
  checkArguments(command, Object.keys(values), rest);
  const project = () => findProject(process.cwd());
  // Where the command was typed (npx in npm workspaces runs it in the package's folder).
  const here = typedFolder(process.cwd());

  switch (command) {
    case 'up':
      await up(project());
      return 0;
    case 'migrate':
      await migrate(project());
      return 0;
    case 'pull':
      await pull(project(), values.env);
      return 0;
    case 'down':
      down(project());
      return 0;
    case 'db-reset':
      dbReset(project());
      return 0;
    case 'mcp':
      if (rest.length > 1) throw new CliError('Usage: unobase mcp [<the Unobase folder>]');
      await mcp(resolve(here, rest[0] ?? '.'));
      return 0;
    case 'config':
      process.stdout.write(configReport(project(), values.env, values.format));
      return 0;
    case 'types':
      await types(project(), values);
      return 0;
    case 'backend-config': {
      const file = backendConfig(project(), values.env);
      console.log(`Wrote ${relative(process.cwd(), file).replaceAll('\\', '/')}`);
      return 0;
    }
    case 'build': {
      for (const file of build(project())) {
        console.log(`Wrote ${relative(process.cwd(), file).replaceAll('\\', '/')}`);
      }
      return 0;
    }
    case 'frontend-config': {
      for (const file of frontendConfig(project(), values.env)) {
        console.log(`Wrote ${relative(process.cwd(), file).replaceAll('\\', '/')}`);
      }
      return 0;
    }
    case 'init': {
      // init <folder>: init makes no folder, it fills the one it runs in.
      if (rest.length > 0 && !(rest.length === 1 && rest[0] === '.')) {
        throw new CliError(
          `unobase init makes no folder: make it (mkdir ${rest[0]}), then run unobase init in it (cd ${rest[0]}).`,
        );
      }
      // Read first: a mistake in a package.json stops it before it writes.
      const pm = projectPackageManager(here);
      const installed = workspaceRoot(here) !== null || hasCli(here);
      const created = init(here, {
        ...(values.name ? { name: values.name } : {}),
        ...(values['base-port'] ? { basePort: values['base-port'] } : {}),
      });
      const block = port(created.project, 0);
      console.log(
        `Created unobase.yaml, unobase-local.yaml and db/ for ${created.project.name} (ports ${block}-${block + 99}, in ` +
          'unobase-local.yaml).',
      );
      console.log('Next:');
      // Run through npx @unobase/cli (pnpm dlx…): the repository gets the command, in its versions.
      if (!installed) {
        // In the project folder: with no package.json above, npm would install it in the Unobase folder. One command
        // per line: Windows PowerShell 5.1 (Windows' default) refuses &&.
        console.log('  cd ..');
        console.log(`  ${pmCommand(pm, 'add', ['-D', '@unobase/cli'])}`);
        console.log(`  cd ${basename(created.unobase)}`);
      }
      console.log(`  ${unobaseCommand(pm)} up        # the database and the services, then the migrations`);
      console.log('  then your backend, with @unobase/core and the features it needs:');
      console.log(`  ${DOCS}/get-started/backend.md`);
      if (nxWithoutPlugin(here)) {
        console.log(
          `  ${pmCommand(pm, 'execute-local', ['nx'])} add @unobase/nx   # Nx: this folder an Nx project, its targets the commands`,
        );
      }
      return 0;
    }
    case 'flyway':
      if (rest.length !== 1 || rest[0] !== 'install') throw new CliError('Usage: unobase flyway install');
      console.log(
        await installFlyway({
          log: (line) => console.error(line),
          progress: progressLine((text) => process.stderr.write(text), process.stderr.isTTY === true, flywayArchive().size),
        }),
      );
      return 0;
    case 'new': {
      const [kind, ...words] = rest;
      if (!['migration', 'function', 'seed'].includes(kind ?? '') || words.length === 0) {
        throw new CliError('Usage: unobase new migration|function|seed <name>');
      }
      const path = createFile(project(), kind as FileKind, words.join(' '), values.env);
      console.log(`Created ${path}`);
      return 0;
    }
  }
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  // The system's own (no right to write there, a full disk) say what and where: no stack trace either.
  const { code, syscall } = e as NodeJS.ErrnoException;
  if (e instanceof CliError || code?.startsWith('ERR_PARSE_ARGS') || syscall) {
    console.error(`unobase: ${(e as Error).message}`);
    process.exitCode = 1;
  } else {
    throw e;
  }
}
