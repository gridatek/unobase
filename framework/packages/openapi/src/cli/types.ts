/**
 * Writes a project's TypeScript types (docs/database/types.md), the same for its frontend and its backend, from its
 * local database: every table, view, composite type and enum of its schemas, its exposed SQL functions, the values map
 * the client reads results with, and with --endpoints its own endpoints, from its spec (the backend's openapi.yaml):
 *
 *   node framework/packages/openapi/src/cli/types.ts --config <config.yaml> --out <file.ts> [--out <file.ts>…]
 *     --name <FunctionMapName> [--endpoints <EndpointMapName> --spec <openapi.yaml>] [--rename <schema.name>=<TypeName>…]
 *     [--command "<how to rerun>"]
 *
 * Each --out gets the same file (a standalone frontend and backend each have one; a monorepo, one they share). The
 * database comes from --config, a config.yaml as a backend reads it (unobase types writes one from the local
 * environment), its ${…} from the variables. No backend has to be running. --rename: unobase.yaml's types.names.
 * With --check, writes nothing and fails if a file is not up to date (CI).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { connectionProblem, createDb, loadConfig } from '@unobase/core/internal';
import { fileSettings } from '@unobase/core/settings';
import { FunctionRegistry } from '@unobase/rpc';

import { loadProjectSpec } from '../project.ts';
import { fixedSpec, openApiDocument } from '../routes.ts';
import { type ApiDocument, generateTypes } from '../types.ts';

const { values } = parseArgs({
  options: {
    config: { type: 'string' },
    out: { type: 'string', multiple: true },
    spec: { type: 'string' },
    name: { type: 'string' },
    endpoints: { type: 'string' },
    rename: { type: 'string', multiple: true, default: [] },
    command: { type: 'string' },
    check: { type: 'boolean', default: false },
  },
});
if (!values.config || !values.out?.length || !values.name) {
  console.error(
    'Usage: types.ts --config <config.yaml> --out <file.ts> [--out <file.ts>…] --name <FunctionMapName> [--endpoints <EndpointMapName> --spec <openapi.yaml>] [--rename <schema.name>=<TypeName>…] [--command "<how to rerun>"] [--check]',
  );
  process.exit(2);
}

/** The file: the types of the local database, and of the spec's endpoints. */
async function generate(functionMap: string, configFile: string): Promise<string> {
  // The project's settings, as its backend reads them (unobase types writes its local ones): the database's.
  const config = loadConfig({
    ...fileSettings(resolve(configFile), process.env),
    ...(values.spec ? { 'openapi.file': values.spec } : {}),
  });
  const db = createDb(config.db);
  try {
    const spec = values.endpoints ? loadProjectSpec(config.api.spec, fixedSpec()) : null;
    if (values.endpoints && !spec) {
      throw new Error(`--endpoints: no spec at ${config.api.spec || '(none: --spec <openapi.yaml>)'}`);
    }
    const functions = new FunctionRegistry(db, { checkIntervalMs: null });
    const document = (await openApiDocument(
      db,
      functions,
      values.endpoints ? config.api.spec : undefined,
      { allTypes: true },
    )) as ApiDocument;
    return generateTypes(document, {
      name: functionMap,
      command: values.command ?? 'types.ts',
      names: Object.fromEntries(values.rename.map((r) => [r.slice(0, r.lastIndexOf('=')), r.slice(r.lastIndexOf('=') + 1)])),
      ...(spec ? { endpoints: { name: values.endpoints!, spec } } : {}),
    });
  } catch (e) {
    const problem = connectionProblem(e);
    if (!problem && (e as Error).name !== 'PostgresError') throw e;
    const reason = problem === 'unreachable' ? 'nothing answers there' : (e as Error).message;
    throw new Error(`The local database, at ${config.db.host}:${config.db.port}: ${reason}. unobase up starts and migrates it`, { cause: e });
  } finally {
    await db.close();
  }
}

let source: string;
try {
  source = await generate(values.name, values.config);
} catch (e) {
  // What the project has to change: the message says it. Anything else is a bug, with its stack.
  const { name, message } = e as Error;
  if (!['Error', 'ConfigError', 'ProjectSpecError'].includes(name)) throw e;
  console.error(message);
  process.exit(1);
}

let stale = false;
for (const file of values.out) {
  const out = resolve(file);
  if (values.check) {
    let current = '';
    try {
      current = readFileSync(out, 'utf8');
    } catch {
      // missing: not up to date
    }
    if (current.replaceAll('\r\n', '\n') === source) {
      console.log(`${file} is up to date.`);
    } else {
      console.error(`${file} is not up to date with the database or the project spec. Run: ${values.command ?? 'types.ts'}`);
      stale = true;
    }
  } else {
    // The frontend or the backend may not exist yet: its folder is made.
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, source);
    console.log(`Wrote ${file}`);
  }
}
if (stale) process.exit(1);
