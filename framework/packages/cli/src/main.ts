#!/usr/bin/env node
/**
 * The unobase command (docs/cli.md). Run it in a project folder, or pass --project <folder>.
 */
import { parseArgs } from 'node:util';

import { backendChoice, FRAMEWORKS, newBackend, PIECES } from './backend.ts';
import { createProject, createStandalone } from './create.ts';
import { createFile, type FileKind } from './files.ts';
import {
  command as pmCommand,
  packageManagerOption,
  PACKAGE_MANAGERS,
  projectPackageManager,
  runningPackageManager,
  unobaseCommand,
} from './package-manager.ts';
import { CliError, findProject, inFolder, workspaceRoot } from './project.ts';
import { relative } from 'node:path';

import {
  admin,
  apiTypes,
  composeAny,
  dbReset,
  dev,
  down,
  environmentOutput,
  migrate,
  migrateWithFlyway,
  up,
} from './tasks.ts';

const USAGE = `Usage: unobase <command> [options]

Create a project:
  create <name>         <name>/: unobase/ (unobase.yaml: the settings; db/: the SQL), the backend (as new backend makes it).
                        The frontend is yours. Inside the Unobase repository: projects/<name> with the next free
                        ports; elsewhere: its own repository. Takes new backend's options, and
                        --package-manager ${PACKAGE_MANAGERS.join('|')} (default: the one running it: pnpm dlx, yarn dlx)

Run a project (in its folder, or with --project <folder>):
  up                    Start PostgreSQL, storage and Mailpit, then migrate (the apps run on their own: dev)
  migrate [--flyway]    Apply the framework's SQL, then unobase/db/, to the database (after changing a SQL file)
                        (--flyway: with the Flyway command line on the PATH, instead of Docker)
  dev                   up, then run the backend with dev mode on, restarted on code changes
  admin                 up, then the framework's admin on the project's database, with dev mode on: the admin
                        backend and the admin frontend, at http://localhost:<port ending in 08>/admin/
  api-types [--check]   Write the TypeScript types of the SQL functions and endpoints (unobase.yaml's api-types,
                        or --out <file.ts> --name <Type> [--endpoints <Type>])
  env [--env <name>] [--format dotenv|json]
                        Write unobase/.env from unobase/unobase.yaml (every command does). With --env: print that
                        environment's settings, for its deployment, after checking none it requires is missing
  down                  Stop everything; the data stays
  db-reset              Stop everything and delete the data
  compose <arguments>   Any Docker Compose command on the project's services: the framework's compose.yaml, then
                        unobase/compose.yaml's (e.g. unobase compose logs postgres)

Create a SQL file with the next number:
  new migration <name>  unobase/db/migrations/V<next>__<name>.sql
  new function <name>   unobase/db/functions/R__1_<next>_<name>.sql
  new policy <name>     unobase/db/policies/R__2_<next>_<name>.sql
  new seed <name> [--env shared|local|staging|production|<your own>]
                        unobase/db/seeds/<env>/R__3 or 4_<next>_<name>.sql (default: shared)

Generate the backend (once: then it's yours; the framework updates its packages, not its files):
  new backend [--framework ${FRAMEWORKS.join('|')}] [--with <pieces>] [--dir <folder>]
                        <folder>/ (default backend/): the backend in that framework (default hono) with the
                        pieces it needs, comma-separated (default all): ${PIECES.join(', ')}
`;

async function main(argv: string[]): Promise<number> {
  // unobase [--project <folder>] compose <arguments>: Docker Compose's own arguments, passed as they are.
  const at = argv[0] === '--project' || argv[0] === '-C' ? 2 : 0;
  if (argv[at] === 'compose') {
    return composeAny(findProject(at === 2 ? argv[1]! : process.cwd()), argv.slice(at + 1));
  }
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      project: { type: 'string', short: 'C' },
      out: { type: 'string' },
      name: { type: 'string' },
      endpoints: { type: 'string' },
      check: { type: 'boolean', default: false },
      flyway: { type: 'boolean', default: false },
      framework: { type: 'string' },
      with: { type: 'string' },
      'package-manager': { type: 'string' },
      dir: { type: 'string' },
      env: { type: 'string' },
      format: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [command, ...rest] = positionals;
  if (values.help || command === undefined || command === 'help') {
    console.log(USAGE);
    return 0;
  }
  const project = () => findProject(values.project ?? process.cwd());

  switch (command) {
    case 'up':
      up(project());
      return 0;
    case 'migrate':
      if (values.flyway) migrateWithFlyway(project());
      else migrate(project());
      return 0;
    case 'down':
      down(project());
      return 0;
    case 'db-reset':
      dbReset(project());
      return 0;
    case 'env': {
      const p = project();
      if (values.env === undefined) {
        console.log(
          `${relative(process.cwd(), p.envFile) || '.env'}: the local settings, from ${inFolder(p, p.config.file)}.`,
        );
      } else {
        process.stdout.write(environmentOutput(p, values.env, values.format));
      }
      return 0;
    }
    case 'api-types':
      apiTypes(project(), values);
      return 0;
    case 'dev':
      return dev(project());
    case 'admin':
      return admin(project(), workspaceRoot(process.cwd()));
    case 'create': {
      const [name, ...extra] = rest;
      if (!name || extra.length > 0) throw new CliError('Usage: unobase create <name>');
      const backend = backendChoice(values);
      const root = workspaceRoot(process.cwd());
      if (root) {
        const created = createProject(root, name, backend);
        const n = created.project.number;
        console.log(`Created projects/${name} (project number ${n}, ports ${10000 + n * 100}-${10099 + n * 100}).`);
        console.log(`Changed ${created.changed.join(', ')} so its backend builds in this repository.`);
        console.log('Next:');
        console.log('  npm install');
        console.log(`  cd projects/${name} && npx unobase dev`);
      } else {
        const running = runningPackageManager();
        const pm = values['package-manager'] ? packageManagerOption(values['package-manager']) : running;
        if (!values['package-manager'] && running.unsupported) {
          console.log(
            `${running.unsupported} isn't supported yet: the project uses npm (--package-manager ${PACKAGE_MANAGERS.join('|')}).`,
          );
        }
        createStandalone(process.cwd(), name, backend, pm);
        console.log(`Created ${name}/ (ports 10100-10199, in its unobase/unobase.yaml; package manager: ${pm.name}).`);
        console.log('Next:');
        console.log(`  cd ${name} && ${pmCommand(pm, 'install')} && ${unobaseCommand(pm)} dev`);
      }
      return 0;
    }
    case 'new': {
      const [kind, ...words] = rest;
      if (kind === 'backend' && words.length === 0) {
        const choice = backendChoice(values);
        const created = newBackend(project(), choice, workspaceRoot(process.cwd()));
        console.log(`Created ${created.dir} (${choice.framework}, pieces: ${choice.pieces.join(', ') || 'none'}).`);
        if (created.changed.length > 0) console.log(`Changed ${created.changed.join(', ')}.`);
        const pm = projectPackageManager(project().dir);
        console.log(`Next: ${pmCommand(pm, 'install')}, then ${unobaseCommand(pm)} dev`);
        return 0;
      }
      if (!['migration', 'function', 'policy', 'seed'].includes(kind ?? '') || words.length === 0) {
        throw new CliError('Usage: unobase new migration|function|policy|seed <name>, or unobase new backend');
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
