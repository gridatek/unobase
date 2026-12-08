/**
 * Writes what comes from @unobase/core's settings catalog: framework/packages/cli/config.schema.json, unobase.yaml's
 * JSON schema (editors complete and check the file with it), and the table of every setting in docs/configuration.md
 * (between its settings-table markers). The CLI's tests check both are up to date.
 *
 *   node tools/config-reference.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { configSchema, settingsTable } from '@unobase/core/settings';
import { format, resolveConfig } from 'prettier';

const root = join(import.meta.dirname, '..');

const schema = join(root, 'framework', 'packages', 'cli', 'config.schema.json');
writeFileSync(
  schema,
  await format(JSON.stringify(configSchema()), { ...(await resolveConfig(schema)), printWidth: 120, filepath: schema }),
);
console.log(`written: ${schema}`);

const docs = join(root, 'docs', 'configuration.md');
const [before, rest] = readFileSync(docs, 'utf8').split('<!-- settings-table:start -->\n');
const after = rest?.split('<!-- settings-table:end -->')[1];
if (after === undefined) throw new Error(`${docs}: no settings-table markers`);
writeFileSync(docs, `${before}<!-- settings-table:start -->\n${settingsTable()}<!-- settings-table:end -->${after}`);
console.log(`written: ${docs}`);
