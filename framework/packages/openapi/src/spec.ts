import { readFileSync } from 'node:fs';

/**
 * The text of a file of this package's spec/ folder (docs/database/openapi.md). The npm package has it in this module, which
 * tools/stage-packages.ts writes: an app built into one folder has the packages' code, not their files.
 */
export function specFile(name: 'openapi.yaml' | 'openapi-functions.sql' | 'swagger-ui.html'): string {
  return readFileSync(new URL(`../spec/${name}`, import.meta.url), 'utf8');
}
