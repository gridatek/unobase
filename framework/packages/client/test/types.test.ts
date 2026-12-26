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

const ENDPOINTS = `
import { createClient } from '../src/index.ts';
interface Project { id: string }
interface Member { email: string }
interface Latest { day: string }
interface Api {
  'GET /api/projects/latest': { path: '/api/projects/latest'; body: never; returns: Latest };
  'GET /api/projects/{id}': { path: \`/api/projects/\${string}\` | \`/api/projects/\${string}?\${string}\`; body: never; returns: Project };
  'GET /api/projects/{id}/members': { path: \`/api/projects/\${string}/members\`; body: never; returns: Member[] };
  'PUT /api/projects/{id}': { path: \`/api/projects/\${string}\`; body: { name: string }; returns: Project };
  'PUT /api/projects/{id}/members': { path: \`/api/projects/\${string}/members\`; body: { emails: string[] }; returns: void };
  'POST /api/projects/{id}/archive': { path: \`/api/projects/\${string}/archive\`; body: never; returns: Project };
}
const client = createClient<{}, Api>({ values: { functions: {}, endpoints: {} } });
const id = '1' as string;
const signal = new AbortController().signal;
`;

test('an endpoint under another, or next to its parameter: its own result and body, not both', () => {
  const right = `
    export const project: Project = await client.get(\`/api/projects/\${id}\`);
    export const asked: Project = await client.get(\`/api/projects/\${id}?full=true\`);
    export const members: Member[] = await client.get(\`/api/projects/\${id}/members\`);
    export const latest: Latest = await client.get('/api/projects/latest');
    await client.put(\`/api/projects/\${id}\`, { name: 'x' });
    await client.put(\`/api/projects/\${id}/members\`, { emails: [] });`;
  assert.deepEqual(errors(ENDPOINTS + right), []);
  for (const wrong of ['`/api/projects/${id}/members`, { name: 1 }', '`/api/projects/${id}`, { nme: 1 }', "'/api/projects/1', { nme: 1 }"]) {
    assert.equal(errors(`${ENDPOINTS}await client.put(${wrong});`).length, 1, wrong);
  }
});

test('a signal on every call, after its arguments or its body', () => {
  const calls = `
    client.get('/api/projects/latest', { signal });
    client.put(\`/api/projects/\${id}\`, { name: 'x' }, { signal });
    client.post(\`/api/projects/\${id}/archive\`);
    client.post(\`/api/projects/\${id}/archive\`, undefined, { signal });
    client.get<string>('/elsewhere', { signal });
    client.delete('/elsewhere', undefined, { signal });
    client.request('GET', '/elsewhere', undefined, { signal });
    client.storage.upload(new Blob([]), { name: 'a.txt', signal });
    client.storage.list({ signal });
    client.storage.download('1', { signal });
    createClient().rpc('any', { a: 1 }, { signal, method: 'QUERY' });`;
  assert.deepEqual(errors(ENDPOINTS + calls), []);
});

test("a function is called with a method it answers: POST, or those of its map's method", () => {
  const functions = `
import { createClient } from '../src/index.ts';
interface Fns {
  hello: { args: { name?: string }; returns: string };
  find: { args: { id: number }; returns: string; method: 'POST' | 'GET' };
  read: { args: {}; returns: string; method: 'GET' | 'QUERY' };
}
const client = createClient<Fns>({ values: { functions: {}, endpoints: {} } });
`;
  const right = `
    client.rpc('hello'); client.rpc('hello', {}, { method: 'POST' });
    client.rpc('find', { id: 1 }); client.rpc('find', { id: 1 }, { method: 'GET' });
    client.rpc('read', {}, { method: 'GET' });`;
  assert.deepEqual(errors(functions + right), []);
  for (const wrong of [
    `client.rpc('hello', {}, { method: 'GET' });`,
    `client.rpc('find', { id: 1 }, { method: 'DELETE' });`,
    // It doesn't answer POST, the default.
    `client.rpc('read');`,
    `client.rpc('read', {}, {});`,
  ]) {
    assert.equal(errors(functions + wrong).length, 1, wrong);
  }
});
