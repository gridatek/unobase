/**
 * Writes what comes from @unobase/core's settings catalog: framework/packages/cli/config.schema.json and
 * environment.schema.json, the JSON schemas of unobase.yaml and of unobase-<name>.yaml (editors complete and check the
 * files with them), and the table of every setting in docs/get-started/configuration.md
 * (between its settings-table markers). The CLI's tests check both are up to date.
 *
 *   node tools/config-reference.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { configSchema, environmentSchema, settingsTable } from '@unobase/core/settings';
import { format, resolveConfig } from 'prettier';

const root = join(import.meta.dirname, '..');

for (const [name, schema] of [
  ['config.schema.json', configSchema()],
  ['environment.schema.json', environmentSchema()],
] as const) {
  const file = join(root, 'framework', 'packages', 'cli', name);
  writeFileSync(
    file,
    await format(JSON.stringify(schema), { ...(await resolveConfig(file)), printWidth: 120, filepath: file }),
  );
  console.log(`written: ${file}`);
}

const docs = join(root, 'docs', 'get-started', 'configuration.md');
const [before, rest] = readFileSync(docs, 'utf8').split('<!-- settings-table:start -->\n');
const after = rest?.split('<!-- settings-table:end -->')[1];
if (after === undefined) throw new Error(`${docs}: no settings-table markers`);
writeFileSync(docs, `${before}<!-- settings-table:start -->\n${settingsTable()}<!-- settings-table:end -->${after}`);
console.log(`written: ${docs}`);
