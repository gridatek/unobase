// The errors a backend answers, as the client throws them.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import ts from 'typescript';

const SRC = resolve(import.meta.dirname, '../src');
let folder: string;
let client: typeof import('../src/index.ts');

// Compiled first: Node runs no TypeScript parameter property (`constructor(readonly status: number)`).
before(async () => {
  folder = mkdtempSync(join(tmpdir(), 'unobase-client-'));
  writeFileSync(join(folder, 'package.json'), '{"type": "module"}');
  const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext };
  for (const name of ['index', 'values']) {
    const source = readFileSync(join(SRC, `${name}.ts`), 'utf8');
    writeFileSync(join(folder, `${name}.js`), ts.transpileModule(source, { compilerOptions }).outputText);
  }
  client = await import(pathToFileURL(join(folder, 'index.js')).href);
});

after(() => {
  if (folder) rmSync(folder, { recursive: true, force: true });
});

/** What the client throws for this answer. */
async function thrown(status: number, body: object): Promise<InstanceType<typeof client.UnobaseError>> {
  const answer = async () => Response.json(body, { status });
  const error = await client
    .createClient({ backendUrl: 'http://backend.test', fetch: answer as typeof fetch })
    .rpc('add_label', { name: 'red' })
    .then(
      () => assert.fail('no error'),
      (e: unknown) => e,
    );
  assert.ok(error instanceof client.UnobaseError);
  return error;
}

test("a constraint's error has its name, to say which value is taken; another error has none", async () => {
  const taken = await thrown(409, { error: 'conflict', message: 'duplicate key value…', constraint: 'labels_name_key' });
  assert.deepEqual([taken.status, taken.code, taken.message], [409, 'conflict', 'duplicate key value…']);
  assert.equal(taken.constraint, 'labels_name_key');

  const refused = await thrown(403, { error: 'forbidden', message: 'Admins only' });
  assert.deepEqual([refused.status, refused.code, refused.message], [403, 'forbidden', 'Admins only']);
  assert.equal(refused.constraint, undefined);
});
