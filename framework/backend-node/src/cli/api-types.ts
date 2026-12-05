/**
 * Writes the TypeScript types of a project's exposed SQL functions (docs/openapi.md, "TypeScript types for the
 * client"), from its local database:
 *
 *   node framework/backend-node/src/cli/api-types.ts --out <file.ts> --name <FunctionMapName> [--command "<how to rerun>"]
 *
 * The database comes from the usual variables (DB_HOST, DB_PORT, DB_NAME, DB_APP_USER, DB_APP_PASSWORD); a project's
 * Nx target sets them (projects/demo/project.json: demo:api-types). No backend has to be running.
 * With --check, writes nothing and fails if the file is not up to date (CI).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { loadConfig } from '../config.ts';
import { createDb } from '../db.ts';
import { openApiDocument } from '../openapi/routes.ts';
import { type ApiDocument, generateApiTypes } from '../openapi/types.ts';
import { FunctionRegistry } from '../rpc/registry.ts';

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    name: { type: 'string' },
    command: { type: 'string' },
    check: { type: 'boolean', default: false },
  },
});
if (!values.out || !values.name) {
  console.error('Usage: api-types.ts --out <file.ts> --name <FunctionMapName> [--command "<how to rerun>"] [--check]');
  process.exit(2);
}

const config = loadConfig(process.env);
const db = createDb(config.db);
let source: string;
try {
  const document = (await openApiDocument(db, new FunctionRegistry(db, { checkIntervalMs: null }))) as ApiDocument;
  source = generateApiTypes(document, { name: values.name, command: values.command ?? 'api-types.ts' });
} finally {
  await db.close();
}

const out = resolve(values.out);
if (values.check) {
  let current = '';
  try {
    current = readFileSync(out, 'utf8');
  } catch {
    // missing: not up to date
  }
  if (current.replaceAll('\r\n', '\n') !== source) {
    console.error(`${values.out} is not up to date with the database's functions. Run: ${values.command ?? 'api-types.ts'}`);
    process.exit(1);
  }
  console.log(`${values.out} is up to date.`);
} else {
  writeFileSync(out, source);
  console.log(`Wrote ${values.out}`);
}
