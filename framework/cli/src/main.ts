#!/usr/bin/env node
/**
 * The unobase command (docs/cli.md). Run it in a project folder, or pass --project <folder>.
 */
import { parseArgs } from 'node:util';

import { type Backend, createProject, createStandalone } from './create.ts';
import { createFile, type FileKind } from './files.ts';
import { CliError, findProject, workspaceRoot } from './project.ts';
import { apiTypes, dbReset, dev, down, migrate, up } from './tasks.ts';

const USAGE = `Usage: unobase <command> [options]

Create a project:
  create <name> [--backend node|java] [--package com.example.name]
                        <name>/: the database (starter SQL), the backend, compose.yaml and .env. Backend only: the
                        frontend is yours. Inside the Unobase repository: projects/<name> with the next free ports,
                        and a Node or Java backend; elsewhere: its own repository, Node backend (the default)

Run a project (in its folder, or with --project <folder>):
  up [--full]           Start PostgreSQL, storage and Mailpit, then migrate (--full: everything in Docker, as in CI)
  migrate               Apply db/ to the database (after changing a SQL file)
  dev [--backend node|java]
                        up, then run the backend with dev mode on
  api-types [--check]   Write the TypeScript types of the SQL functions and endpoints (unobase.json's apiTypes,
                        or --out <file.ts> --name <Type> [--endpoints <Type>])
  down                  Stop everything; the data stays
  db-reset              Stop everything and delete the data

Create a SQL file with the next number:
  new migration <name>  db/migrations/V<next>__<name>.sql
  new function <name>   db/functions/R__1_<next>_<name>.sql
  new policy <name>     db/policies/R__2_<next>_<name>.sql
  new seed <name> [--env shared|local|staging|production]
                        db/seeds/<env>/R__3 or 4_<next>_<name>.sql (default: shared)
`;

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      project: { type: 'string', short: 'C' },
      full: { type: 'boolean', default: false },
      backend: { type: 'string' },
      out: { type: 'string' },
      name: { type: 'string' },
      endpoints: { type: 'string' },
      check: { type: 'boolean', default: false },
      env: { type: 'string' },
      package: { type: 'string' },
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
      up(project(), values.full);
      return 0;
    case 'migrate':
      migrate(project());
      return 0;
    case 'down':
      down(project());
      return 0;
    case 'db-reset':
      dbReset(project());
      return 0;
    case 'api-types':
      apiTypes(project(), values);
      return 0;
    case 'dev':
      return dev(project(), values.backend);
    case 'create': {
      const [name, ...extra] = rest;
      if (!name || extra.length > 0) throw new CliError('Usage: unobase create <name> [--backend node|java]');
      const backend = (values.backend ?? 'node') as Backend;
      const root = workspaceRoot(process.cwd());
      if (root) {
        const created = createProject(root, name, backend, values.package);
        const n = created.project.number;
        console.log(`Created projects/${name} (project number ${n}, ports ${10000 + n * 100}-${10099 + n * 100}).`);
        console.log(`Changed ${created.changed.join(', ')} so its backend builds in this repository.`);
        console.log('Next:');
        if (backend === 'node') console.log('  npm install');
        console.log(`  cd projects/${name} && npx unobase dev`);
      } else {
        createStandalone(process.cwd(), name, backend);
        console.log(`Created ${name}/ (ports 10100-10199, in its .env).`);
        console.log('Next:');
        console.log(`  cd ${name} && npm install && npx unobase dev`);
      }
      return 0;
    }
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
