// The client's types, compiled as an app compiles them: what a typed client must be given.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';

import ts from 'typescript';

const APP = resolve(import.meta.dirname, 'app.ts');

/** Compiles `code` as a file next to the tests, importing the client's source; its errors' messages. */
function errors(code: string): string[] {
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowImportingTsExtensions: true,
    // As a new Vite project's tsconfig: the client brings Temporal's types.
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version, ...rest) =>
    resolve(name) === APP ? ts.createSourceFile(name, code, version) : read(name, version, ...rest);
  host.fileExists = ((exists) => (name: string) => resolve(name) === APP || exists(name))(host.fileExists.bind(host));
  const program = ts.createProgram([APP], options, host);
  return ts
    .getPreEmitDiagnostics(program)
    .map((d) => `${d.file && resolve(d.file.fileName) === APP ? '' : (d.file?.fileName ?? '') + ': '}${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`);
}

const HEADER = `
import { createClient, type Values } from '../src/index.ts';
interface Fns { list_events: { args: {}; returns: { at: Temporal.Instant }[] } }
const values = { functions: { list_events: [{ at: 'instant' }] }, endpoints: {} } as const satisfies Values;
`;

test('a typed client is given the values map: its types promise Temporal values, which only the map delivers', () => {
  const missing = errors(`${HEADER}createClient<Fns>({ backendUrl: '' });`);
  assert.equal(missing.length, 1, missing.join('\n'));
  assert.match(missing[0]!, /values/);
  assert.deepEqual(errors(`${HEADER}const c = createClient<Fns>({ values }); c.rpc('list_events', {}).then(([e]) => e!.at.epochMilliseconds);`), []);
});

test('an untyped client needs no map: its results are what JSON gives', () => {
  assert.deepEqual(errors(`${HEADER}createClient(); createClient({ backendUrl: '' }); createClient({ values });`), []);
});
