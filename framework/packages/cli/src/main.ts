#!/usr/bin/env node
/**
 * The unobase command (docs/get-started/cli.md). Run it in the project's Unobase folder, the one with unobase.yaml.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { createFile, type FileKind } from './files.ts';
import { flywayArchive, installFlyway, progressLine } from './flyway.ts';
import { adminConfig, backendConfig } from './backend-config.ts';
import { frontendConfig } from './frontend-config.ts';
import { init } from './init.ts';
import { command as pmCommand, projectPackageManager, unobaseCommand } from './package-manager.ts';
import { CliError, findProject, typedFolder, workspaceRoot } from './project.ts';
import { port } from './template.ts';

import { admin, composeAny, dbReset, down, configReport, migrate, types, up } from './tasks.ts';

const USAGE = `Usage: unobase <command> [options]

Start (in your repository, as supabase init: mkdir unobase, cd unobase, then):
  init [--name <name>] [--base-port <port>]
                        In this folder, empty: unobase.yaml (the configuration), unobase-local.yaml (this machine's,
                        with free ports, or --base-port <port>, e.g. 10700) and db/ (the SQL). The backend and the
                        frontend are yours: the backend uses the @unobase packages (docs/get-started/backend.md).

Run a project (in its Unobase folder, the one with unobase.yaml: cd unobase):
  up                    Start PostgreSQL, storage and Mailpit, then migrate (your backend runs on its own)
  migrate               Apply the framework's SQL, then unobase/db/, to the database (after changing a SQL file),
                        at UB_ENV's database (default local), with Flyway as migrate.runner says: download (its
                        command line, downloaded once for this machine) or docker (its image: Linux on arm64)
  admin                 up, then the framework's admin on the project's database, with dev mode on: the admin
                        backend and the admin frontend, at the local admin-backend.url (/admin/)
  types [--check]       Write the project's TypeScript types, the same for the frontend and the backend: tables,
                        views, enums, SQL functions and endpoints (unobase.yaml's types, or --out <file.ts>
                        --name <Type> [--endpoints <Type> --spec <openapi.yaml>])
  config [--env <name>] [--format text|json]
                        An environment's settings (default local), from unobase.yaml, and the variables its
                        deployment provides; another environment is checked: what it requires must be there
  backend-config [--env <name>] [--admin]
                        Write the backend's config.yaml (its settings, \${…} as written) in the environment's
                        backend.config-dir (default local); --admin: the admin backend's, at admin-backend.url, in
                        admin-backend.config-dir (else data/admin)
  frontend-config [--env <name>] [--admin]
                        Write the frontend's config.json (its backendUrl, storageUrl) in the environment's
                        frontend.config-dir (default local); --admin: the admin page's, hosted on its own, in
                        admin-frontend.config-dir
  down                  Stop everything; the data stays
  db-reset              Stop everything and delete the data
  compose <arguments>   Any Docker Compose command on the project's services: the framework's compose.yaml, then
                        unobase/compose.yaml's (e.g. unobase compose logs postgres)

Flyway's command line (migrate.runner: download, docs/database/migrations.md), anywhere:
  flyway install        Download it now, once for this machine, in the user's cache folder (CI caches, offline
                        work); unobase migrate downloads it when it isn't there yet

Create a SQL file with the next number:
  new migration <name>  unobase/db/migrations/V<next>__<name>.sql
  new function <name>   unobase/db/functions/R__1_<next>_<name>.sql
  new policy <name>     unobase/db/policies/R__2_<next>_<name>.sql
  new seed <name> [--env shared|local|staging|<your own>]
                        unobase/db/seeds/<env>/R__3 or 4_<next>_<name>.sql (default: shared; never production)

`;

/** Whether a package.json at or above `dir` (a monorepo's root) has @unobase/cli, as a dependency or a dev dependency. */
/** Whether `dir` is in an Nx workspace (nx.json at or above it) that doesn't register @unobase/nx yet. */
function nxWithoutPlugin(dir: string): boolean {
  for (let current = resolve(dir); ; current = dirname(current)) {
    const file = join(current, 'nx.json');
    if (existsSync(file)) {
      const plugins = (JSON.parse(readFileSync(file, 'utf8')) as { plugins?: (string | { plugin: string })[] }).plugins;
      return !(plugins ?? []).some((p) => (typeof p === 'string' ? p : p.plugin) === '@unobase/nx');
    }
    if (dirname(current) === current) return false;
  }
}

function hasCli(dir: string): boolean {
  for (let current = resolve(dir); ; current = dirname(current)) {
    const file = join(current, 'package.json');
    if (existsSync(file)) {
      const pkg = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, string> | undefined>;
      if (pkg['dependencies']?.['@unobase/cli'] ?? pkg['devDependencies']?.['@unobase/cli']) return true;
    }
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
      out: { type: 'string' },
      name: { type: 'string' },
      endpoints: { type: 'string' },
      check: { type: 'boolean', default: false },
      admin: { type: 'boolean', default: false },
      flyway: { type: 'boolean', default: false },
      spec: { type: 'string' },
      env: { type: 'string' },
      format: { type: 'string' },
      'base-port': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [command, ...rest] = positionals;
  if (values.help || command === undefined || command === 'help') {
    console.log(USAGE);
    return 0;
  }
  const project = () => findProject(process.cwd());
  // Where the command was typed (npx in npm workspaces runs it in the package's folder).
  const here = typedFolder(process.cwd());

  switch (command) {
    case 'up':
      await up(project());
      return 0;
    case 'migrate':
      if (values.flyway) {
        throw new CliError('--flyway is now migrate.runner: download in unobase.yaml: Flyway downloaded once for this machine (docs/database/migrations.md)');
      }
      await migrate(project());
      return 0;
    case 'down':
      down(project());
      return 0;
    case 'db-reset':
      dbReset(project());
      return 0;
    case 'config':
      process.stdout.write(configReport(project(), values.env, values.format));
      return 0;
    case 'types':
      types(project(), values);
      return 0;
    case 'api-types':
    case 'db-types':
      throw new CliError(`unobase ${command} is now unobase types (docs/database/types.md)`);
    case 'backend-config': {
      const file = values.admin ? adminConfig(project(), values.env) : backendConfig(project(), values.env);
      console.log(`Wrote ${relative(process.cwd(), file).replaceAll('\\', '/')}`);
      return 0;
    }
    case 'frontend-config': {
      const file = frontendConfig(project(), values.env, process.env, values.admin);
      console.log(`Wrote ${relative(process.cwd(), file).replaceAll('\\', '/')}`);
      return 0;
    }
    case 'admin':
      return admin(project(), workspaceRoot(process.cwd()));
    case 'init': {
      // init <folder>: init makes no folder, it fills the one it runs in.
      if (rest.length > 0 && !(rest.length === 1 && rest[0] === '.')) {
        throw new CliError(
          `unobase init makes no folder: make it (mkdir ${rest[0]}), then run unobase init in it (cd ${rest[0]}).`,
        );
      }
      const created = init(here, {
        ...(values.name ? { name: values.name } : {}),
        ...(values['base-port'] ? { basePort: values['base-port'] } : {}),
      });
      const block = port(created.project, 0);
      const pm = projectPackageManager(here);
      console.log(
        `Created unobase.yaml, unobase-local.yaml and db/ for ${created.project.name} (ports ${block}-${block + 99}, in ` +
          'unobase-local.yaml).',
      );
      console.log('Next:');
      // Run through npx @unobase/cli (pnpm dlx…): the repository gets the command, in its versions.
      if (!workspaceRoot(here) && !hasCli(here)) {
        // In the project folder: with no package.json above, npm would install it in the Unobase folder. One command
        // per line: Windows PowerShell 5.1 (Windows' default) refuses &&.
        console.log('  cd ..');
        console.log(`  ${pmCommand(pm, 'add', ['-D', '@unobase/cli'])}`);
        console.log(`  cd ${basename(created.unobase)}`);
      }
      console.log(`  ${unobaseCommand(pm)} up        # the database and the services, then the migrations`);
      console.log('  then your backend, with @unobase/core and the pieces it needs (docs/get-started/backend.md)');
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
      if (!['migration', 'function', 'policy', 'seed'].includes(kind ?? '') || words.length === 0) {
        throw new CliError('Usage: unobase new migration|function|policy|seed <name>');
      }
      const path = createFile(project(), kind as FileKind, words.join(' '), values.env);
      console.log(`Created ${path}`);
      return 0;
    }
    default:
      throw new CliError(`Unknown command: ${command}. Run unobase help.`);
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  if (e instanceof CliError || (e as NodeJS.ErrnoException).code?.startsWith('ERR_PARSE_ARGS')) {
    console.error(`unobase: ${(e as Error).message}`);
    process.exitCode = 1;
  } else {
    throw e;
  }
}
