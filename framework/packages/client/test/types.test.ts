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
    // As a new Vite project's tsconfig.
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

/** As `unobase types` writes a project's database: Supabase's generator. */
const DATABASE = `
import { createClient } from '../src/index.ts';
type Database = {
  fn: {
    Tables: { [_ in never]: never }
    Functions: {
      hello: { Args: { name?: string }; Returns: string }
      find: { Args: { id: number }; Returns: { id: number; at: string } }
      ping: { Args: Record<PropertyKey, never>; Returns: undefined }
    }
  }
}
`;

test("a client typed by the project's database: its functions, their arguments and results", () => {
  const right = `
    const client = createClient<Database>({ backendUrl: '' });
    export const greeting: string = await client.rpc('hello');
    export const found: { at: string } = await client.rpc('find', { id: 1 }, { method: 'GET' });
    await client.rpc('hello', { name: 'x' }); await client.rpc('ping'); await client.rpc('ping', {});`;
  assert.deepEqual(errors(DATABASE + right), []);
  for (const wrong of [`client.rpc('nothing')`, `client.rpc('find')`, `client.rpc('find', { id: 'a' })`, `client.rpc('hello', {}, { method: 'HEAD' })`]) {
    assert.equal(errors(`${DATABASE}const client = createClient<Database>(); void ${wrong};`).length, 1, wrong);
  }
});

test('an untyped client: any function, its result unknown', () => {
  assert.deepEqual(errors(`${DATABASE}export const result: unknown = await createClient().rpc('any', { a: 1 }); createClient({ backendUrl: '' });`), []);
  assert.equal(errors(`${DATABASE}export const result: string = await createClient().rpc('any');`).length, 1);
});

test('a function moved to code, in the endpoint map: called as before, typed by its description', () => {
  const moved = `
interface Api {
  'POST /api/rpc/hello': { path: '/api/rpc/hello'; body: { name?: string }; returns: { text: string } };
  'GET /api/rpc/now': { path: '/api/rpc/now'; body: never; returns: string };
}
const client = createClient<Database, Api>();`;
  assert.deepEqual(
    errors(`${DATABASE}${moved}
    export const greeting: { text: string } = await client.rpc('hello', { name: 'x' });
    export const now: string = await client.rpc('now', {}, { method: 'GET' });
    await client.rpc('now'); await client.rpc('find', { id: 1 });`),
    [],
  );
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
const client = createClient<{}, Api>();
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

