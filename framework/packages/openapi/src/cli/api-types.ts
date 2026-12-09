/**
 * Writes the TypeScript types of a project's exposed SQL functions (docs/database/openapi.md, "TypeScript types for the
 * client"), from its local database, and with --endpoints the types of its own endpoints, from its spec
 * (the backend's openapi.yaml, openapi.file, docs/database/openapi.md, "Custom endpoints"):
 *
 *   node framework/packages/openapi/src/cli/api-types.ts --config <config.yaml> --out <file.ts> --name <FunctionMapName>
 *     [--endpoints <EndpointMapName> --spec <openapi.yaml>] [--command "<how to rerun>"]
 *
 * The database comes from --config, a config.yaml as a backend reads it (unobase api-types writes one from the local
 * environment), its ${…} from the variables. No backend has to be running.
 * With --check, writes nothing and fails if the file is not up to date (CI).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { createDb, loadConfig } from '@unobase/core/internal';
import { fileSettings } from '@unobase/core/settings';
import { FunctionRegistry } from '@unobase/rpc';

import { loadProjectSpec } from '../project.ts';
import { fixedSpec, openApiDocument } from '../routes.ts';
import { type ApiDocument, generateApiTypes } from '../types.ts';

const { values } = parseArgs({
  options: {
    config: { type: 'string' },
    out: { type: 'string' },
    spec: { type: 'string' },
    name: { type: 'string' },
    endpoints: { type: 'string' },
    command: { type: 'string' },
    check: { type: 'boolean', default: false },
  },
});
if (!values.config || !values.out || !values.name) {
  console.error(
    'Usage: api-types.ts --config <config.yaml> --out <file.ts> --name <FunctionMapName> [--endpoints <EndpointMapName> --spec <openapi.yaml>] [--command "<how to rerun>"] [--check]',
  );
  process.exit(2);
}

// The project's settings, as its backend reads them (unobase api-types writes its local ones): the database's.
const config = loadConfig({
  ...fileSettings(resolve(values.config), process.env),
  ...(values.spec ? { 'openapi.file': values.spec } : {}),
});
const db = createDb(config.db);
let source: string;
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
  // The frontend may not exist yet: its folder is made.
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, source);
  console.log(`Wrote ${values.out}`);
}
