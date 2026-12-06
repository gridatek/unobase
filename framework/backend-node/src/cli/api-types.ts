/**
 * Writes the TypeScript types of a project's exposed SQL functions (docs/openapi.md, "TypeScript types for the
 * client"), from its local database, and with --endpoints the types of its own endpoints, from its spec
 * (UB_API_LOCATION/openapi.yaml, docs/openapi.md, "Custom endpoints"):
 *
 *   node framework/backend-node/src/cli/api-types.ts --out <file.ts> --name <FunctionMapName>
 *     [--endpoints <EndpointMapName>] [--command "<how to rerun>"]
 *
 * The database comes from the usual variables (UB_DB_HOST, UB_DB_PORT, UB_DB_NAME, UB_DB_APP_USER, UB_DB_APP_PASSWORD); a project's
 * Nx target sets them and UB_API_LOCATION (projects/demo/project.json: demo:api-types). No backend has to be
 * running.
 * With --check, writes nothing and fails if the file is not up to date (CI).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { loadConfig } from '../config.ts';
import { createDb } from '../db.ts';
import { loadProjectSpec } from '../openapi/project.ts';
import { fixedSpec, openApiDocument } from '../openapi/routes.ts';
import { type ApiDocument, generateApiTypes } from '../openapi/types.ts';
import { FunctionRegistry } from '../rpc/registry.ts';

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    name: { type: 'string' },
    endpoints: { type: 'string' },
    command: { type: 'string' },
    check: { type: 'boolean', default: false },
  },
});
if (!values.out || !values.name) {
  console.error(
    'Usage: api-types.ts --out <file.ts> --name <FunctionMapName> [--endpoints <EndpointMapName>] [--command "<how to rerun>"] [--check]',
  );
  process.exit(2);
}

// No emails and no sessions here: the app URL and the auth secret (required by the backend) are not used.
const config = loadConfig({
  UB_APP_URL: 'http://localhost',
  UB_AUTH_SECRET: 'unused-by-api-types-'.repeat(2),
  ...process.env,
});
const db = createDb(config.db);
let source: string;
try {
  const spec = values.endpoints ? loadProjectSpec(config.api.location, fixedSpec()) : null;
  if (values.endpoints && !spec) {
    throw new Error(`--endpoints: no project spec at ${config.api.location}/openapi.yaml (UB_API_LOCATION)`);
  }
  const functions = new FunctionRegistry(db, { checkIntervalMs: null });
  const document = (await openApiDocument(
    db,
    functions,
    values.endpoints ? config.api.location : undefined,
  )) as ApiDocument;
  source = generateApiTypes(document, {
    name: values.name,
    command: values.command ?? 'api-types.ts',
    ...(spec ? { endpoints: { name: values.endpoints!, spec } } : {}),
  });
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
    console.error(
      `${values.out} is not up to date with the database's functions or the project spec. Run: ${values.command ?? 'api-types.ts'}`,
    );
    process.exit(1);
  }
  console.log(`${values.out} is up to date.`);
} else {
  writeFileSync(out, source);
  console.log(`Wrote ${values.out}`);
}
