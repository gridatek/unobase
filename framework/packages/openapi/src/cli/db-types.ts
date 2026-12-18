/**
 * Writes the backend's TypeScript types of a project's tables, views, composite types and enums (docs/get-started/backend.md,
 * "Typed queries: db-types"), from its local database: every one of its schemas', not the framework's.
 *
 *   node framework/packages/openapi/src/cli/db-types.ts --config <config.yaml> --out <file.ts> [--command "<how to rerun>"]
 *
 * The database comes from --config, a config.yaml as a backend reads it (unobase db-types writes one from the local
 * environment). With --check, writes nothing and fails if the file is not up to date (CI).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { createDb, loadConfig } from '@unobase/core/internal';
import { fileSettings } from '@unobase/core/settings';

import { databaseTypes } from '../routes.ts';
import { generateDbTypes } from '../types.ts';

const { values } = parseArgs({
  options: {
    config: { type: 'string' },
    out: { type: 'string' },
    command: { type: 'string' },
    check: { type: 'boolean', default: false },
  },
});
if (!values.config || !values.out) {
  console.error(
    'Usage: db-types.ts --config <config.yaml> --out <file.ts> [--command "<how to rerun>"] [--check]',
  );
  process.exit(2);
}

const config = loadConfig(fileSettings(resolve(values.config), process.env));
const db = createDb(config.db);
let source: string;
try {
  source = generateDbTypes(await databaseTypes(db.sql), {
    command: values.command ?? 'db-types.ts',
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
      `${values.out} is not up to date with the database's tables and types. Run: ${values.command ?? 'db-types.ts'}`,
    );
    process.exit(1);
  }
  console.log(`${values.out} is up to date.`);
} else {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, source);
  console.log(`Wrote ${values.out}`);
}
