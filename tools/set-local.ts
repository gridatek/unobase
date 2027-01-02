/**
 * Changes a project's settings on this machine (CI): writes keys in its unobase/unobase-local.yaml, what differs here
 * (docs/get-started/configuration.md), its comments kept. A value is YAML: `false`, `[a, b]`, `${NAME:default}`. An empty value
 * leaves the key as written (`apps.api.url=$URL`, with URL unset in some runs).
 *
 *   node tools/set-local.ts <project folder> <key>=<value>...
 *   node tools/set-local.ts projects/demo storage.type=s3 'apps.api.port=${PORT:10101}'
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { parse, parseDocument } from 'yaml';

const [project, ...pairs] = process.argv.slice(2);
if (!project || pairs.length === 0 || pairs.some((pair) => !pair.includes('='))) {
  console.error('Usage: node tools/set-local.ts <project folder> <key>=<value>...');
  process.exit(2);
}
const file = join(project, 'unobase', 'unobase-local.yaml');
if (!existsSync(file)) {
  console.error(`${file}: no such file`);
  process.exit(1);
}
const document = parseDocument(readFileSync(file, 'utf8'));
for (const pair of pairs) {
  const at = pair.indexOf('=');
  const key = pair.slice(0, at);
  const text = pair.slice(at + 1);
  if (text === '') {
    console.log(`${file}: ${key} as written (no value)`);
    continue;
  }
  // ${…} stays a string; the rest as YAML.
  const value: unknown = text.includes('${') ? text : parse(text);
  document.setIn(key.split('.'), value);
  console.log(`${file}: ${key} = ${text}`);
}
writeFileSync(file, document.toString({ lineWidth: 0 }));
