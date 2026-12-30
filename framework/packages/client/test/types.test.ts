// The client's types, compiled as an app compiles them: what a typed client must be given.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';

import ts from 'typescript';

const APP = resolve(import.meta.dirname, 'app.ts');

/** Compiles `code` as a file next to the tests, importing the client's source; its errors' messages. */
function errors(code: string, ...libs: string[]): string[] {
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowImportingTsExtensions: true,
    // As a new Vite project's tsconfig.
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', ...libs],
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
type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];
type Database = {
  fn: {
    Tables: { [_ in never]: never }
    Functions: {
      hello: { Args: { name?: string }; Returns: string }
      find: { Args: { id: number }; Returns: { id: number; at: string } }
      ping: { Args: Record<PropertyKey, never>; Returns: undefined }
      book: { Args: { at: string; mood?: 'happy' | 'sad'; all?: string[]; trip?: { leaves: string | null; seats: number }; meta?: Json }; Returns: undefined }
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

test("an argument that is a text takes Temporal's values too, and nothing else than before", () => {
  const client = `${DATABASE}const client = createClient<Database>(); const at = Temporal.Now.zonedDateTimeISO();`;
  const right = `
    await client.rpc('book', { at, all: [at, at.toInstant(), 'a text'], trip: { leaves: at, seats: 1 }, mood: 'happy', meta: { a: [1, { b: null }] } });
    await client.rpc('book', { at: at.toPlainDate() }, { method: 'GET' }); await client.rpc('book', { at: '2026-12-30T09:00Z', trip: { leaves: null, seats: 2 } });
    await createClient().rpc('any', { at });`;
  assert.deepEqual(errors(client + right, 'lib.esnext.temporal.d.ts'), []);
  for (const wrong of ['{ at: 5 }', '{ at: {} }', '{ at, mood: at }', "{ at, mood: 'other' }", '{ at, trip: { leaves: at, seats: at } }', '{ at, all: at }', '{ at, more: 1 }', '{}']) {
    assert.equal(errors(`${client}void client.rpc('book', ${wrong});`, 'lib.esnext.temporal.d.ts').length, 1, wrong);
  }
});

test('an untyped client: any function, its result unknown', () => {
  assert.deepEqual(errors(`${DATABASE}export const result: unknown = await createClient().rpc('any', { a: 1 }); createClient({ backendUrl: '' });`), []);
  assert.equal(errors(`${DATABASE}export const result: string = await createClient().rpc('any');`).length, 1);
});

test("the project's own routes: any path, with the type given to the call; a signal on every call", () => {
  const calls = `
    interface Project { id: string }
    const client = createClient<Database>();
    const signal = new AbortController().signal;
    export const project: Project = await client.get<Project>('/api/projects/1');
    export const made: Project = await client.post<Project>('/api/projects', { name: 'x' }, { signal });
    export const unknown: unknown = await client.get('/api/projects/1', { signal });
    await client.put<Project>('/api/projects/1', { name: 'x' }); await client.patch('/api/projects/1', new FormData());
    await client.delete('/api/projects/1', undefined, { signal });
    client.request('GET', '/elsewhere', undefined, { signal });
    await client.authConfig({ signal });
    client.storage.upload(new Blob([]), { name: 'a.txt', signal });
    let { files, older } = await client.storage.list({ signal });
    while (older) ({ files, older } = await client.storage.list({ before: older }));
    export const names: string[] = files.map((file) => file.name);
    client.storage.download('1', { signal });
    createClient().rpc('any', { a: 1 }, { signal, method: 'QUERY' });`;
  assert.deepEqual(errors(DATABASE + calls), []);
  for (const wrong of ["const answer = await createClient<Database>().get('/api/projects/1'); export const id: string = answer;", 'export const client = createClient<Database, {}>();']) {
    assert.equal(errors(DATABASE + wrong).length, 1, wrong);
  }
});

test("external mode's login is there when the app asks for external mode; maybe null when it can't be known", () => {
  const right = `
    const client = createClient<Database>({ auth: 'external', backendUrl: '' });
    await client.external.login({ redirect: '/' });
    export const greeting: string = await client.rpc('hello');
    export const any: import('../src/index.ts').UnobaseClient<Database> = client;
    export const maybe = createClient({ auth: Math.random() > 0.5 ? 'external' : 'cookie' }).external?.login();`;
  assert.deepEqual(errors(DATABASE + right), []);
  for (const options of ['', "{ auth: 'cookie' }", '{} as { auth?: "external" }']) {
    assert.equal(errors(`${DATABASE}createClient(${options}).external.login();`).length, 1, options);
  }
});

test('what the client keeps for itself is not in its types', () => {
  const client = `${DATABASE}const client = createClient(); const channel = client.channel('user'); client.realtime.close(); void channel.joined;`;
  assert.deepEqual(errors(client), []);
  for (const inside of [
    'client.realtime.sessionChanged(true)', "client.realtime.tokenChanged('')", 'client.realtime.reopen()', 'client.realtime.send({})',
    "client.realtime.channel('user')", 'channel.handlers', "client.send('GET', '/api/x', undefined, {}, true)",
  ]) {
    assert.equal(errors(`${client} void ${inside};`).length, 1, inside);
  }
});
