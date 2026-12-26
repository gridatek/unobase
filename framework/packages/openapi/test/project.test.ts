/**
 * The project's own spec (docs/database/openapi.md, "Custom endpoints"): its rules, the merge into the document, and the
 * warnings comparing it with the app's routes.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { compareRoutes, databaseTypesOf, loadProjectSpec, mergeProjectSpec, ProjectSpecError } from '../../openapi/src/project.ts';
import { fixedSpec } from '../../openapi/src/routes.ts';

const folders: string[] = [];
after(() => folders.forEach((f) => rmSync(f, { recursive: true, force: true })));

/** A project folder with this openapi.yaml (or none). */
function project(yaml?: string): string {
  const folder = mkdtempSync(join(tmpdir(), 'unobase-api-'));
  folders.push(folder);
  const file = join(folder, 'openapi.yaml');
  if (yaml !== undefined) writeFileSync(file, yaml);
  return file;
}

const VALID = `
tags: [{ name: custom }]
paths:
  /custom/things/{id}:
    get:
      operationId: thing
      responses:
        '200': { description: A thing, content: { application/json: { schema: { $ref: '#/components/schemas/Thing' } } } }
        '401': { $ref: '#/components/responses/Unauthorized' }
components:
  schemas:
    Thing: { type: object, properties: { owner: { $ref: '#/components/schemas/User' } } }
`;

function problems(yaml: string): string {
  try {
    loadProjectSpec(project(yaml), fixedSpec());
  } catch (e) {
    assert.ok(e instanceof ProjectSpecError);
    return e.message;
  }
  assert.fail('expected the spec to be refused');
}

test('no file: no project spec', () => {
  assert.equal(loadProjectSpec(project(), fixedSpec()), null);
});

test('a valid spec, merged after the framework', () => {
  const spec = loadProjectSpec(project(VALID), fixedSpec())!;
  const document = fixedSpec();
  mergeProjectSpec(document, spec);
  assert.ok(document.paths!['/api/auth/get-session']);
  assert.ok(document.paths!['/custom/things/{id}']);
  assert.ok(document.components!['schemas']!['Thing']);
  assert.ok(document.components!['schemas']!['User']);
  assert.deepEqual(document.tags!.at(-1), { name: 'custom' });
});

test('framework paths, names and unknown refs are refused, all problems at once', () => {
  const message = problems(`
info: { title: nope }
paths:
  /api/auth/get-session: { get: { responses: {} } }
  /api/rpc/hello/more: { post: { responses: {} } }
  /api/docs: { get: { responses: {} } }
  /api/admin/users: { get: { responses: {} } }
  custom: { get: { responses: {} } }
  /custom/x: { fetch: {} }
components:
  schemas:
    User: { type: object }
    public.things: { type: object }
  examples: {}
  responses:
    Broken: { $ref: '#/components/schemas/Missing' }
`);
  for (const expected of [
    'unknown key "info"',
    'path "/api/auth/get-session" is the framework\'s',
    'path "/api/rpc/hello/more" is the framework\'s',
    'path "/api/docs" is the framework\'s',
    'path "/api/admin/users" is the framework\'s',
    'path "custom" must start with /',
    'path "/custom/x": unknown method "fetch"',
    'schemas name "User" is the framework\'s',
    'schemas name "public.things" must match',
    'unknown component kind "examples"',
    '$ref "#/components/schemas/Missing" points to no schema',
  ]) {
    assert.ok(message.includes(expected), `missing: ${expected}\n${message}`);
  }
});

test("a reference to a type of the database, by its SQL name: checked once there is a database", () => {
  const spec = loadProjectSpec(
    project(VALID.replace('$ref: \'#/components/schemas/Thing\'', "$ref: '#/components/schemas/public.things'")),
    fixedSpec(),
  )!;
  assert.deepEqual(databaseTypesOf(spec), ['public.things']);
  assert.deepEqual(databaseTypesOf(loadProjectSpec(project(VALID), fixedSpec())!), []);
});

test('/api/rpc/<name>: an RPC function moved to code, described like the generated ones', () => {
  const spec = loadProjectSpec(
    project(`
paths:
  /api/rpc/hello:
    post:
      tags: [functions]
      operationId: hello
      responses: { '200': { description: A greeting, content: { application/json: { schema: { type: string } } } } }
`),
    fixedSpec(),
  )!;
  const document = fixedSpec();
  mergeProjectSpec(document, spec);
  assert.ok(document.paths!['/api/rpc/hello'], 'it replaces the generated path of the SQL function');
  // Only one of its methods, copied from the document: the others stay as the SQL function's, and one is the main one.
  const post = (operationId: string) =>
    loadProjectSpec(project(`paths: { /api/rpc/hello: { post: { tags: [functions], operationId: ${operationId}, responses: {} } } }`), fixedSpec())!;
  for (const [operationId, get] of [['hello.post', 'hello'], ['hello', 'hello.get']] as const) {
    const generated: Parameters<typeof mergeProjectSpec>[0] = { paths: { '/api/rpc/hello': { get: { operationId: 'hello' }, post: { operationId: 'hello.post' } } } };
    mergeProjectSpec(generated, post(operationId));
    assert.deepEqual(generated.paths!['/api/rpc/hello'], { get: { operationId: get }, post: { tags: ['functions'], operationId, responses: {} } });
  }
  loadProjectSpec(
    project(`
paths:
  /api/rpc/read_it:
    get: { tags: [functions], operationId: read_it, responses: {} }
    delete: { tags: [functions], operationId: read_it.delete, responses: {} }
    query: { tags: [functions], operationId: read_it.query, responses: {} }
`),
    fixedSpec(),
  );

  const message = problems(`
paths:
  /api/rpc/one: { get: { responses: {} } }
  /api/rpc/two: { post: { operationId: other, responses: {} } }
  /api/rpc/three: { post: { operationId: three, tags: [custom], responses: {} } }
  /api/rpc/four: { head: { operationId: four, tags: [functions], responses: {} } }
  /api/rpc/five: { summary: nothing }
  /api/rpc/six: { get: { operationId: six, tags: [functions], responses: {} }, post: { operationId: six, tags: [functions], responses: {} } }
`);
  for (const expected of [
    'path "/api/rpc/one": get: operationId must be "one" (its main method) or "one.get"',
    'path "/api/rpc/one": get: tags must include "functions"',
    'path "/api/rpc/two": post: operationId must be "two" (its main method) or "two.post"',
    'path "/api/rpc/two": post: tags must include "functions"',
    'path "/api/rpc/three": post: tags must include "functions"',
    'path "/api/rpc/four" is an RPC function: its methods are get, query, post, put, patch, delete, not head',
    'path "/api/rpc/five" is an RPC function: it needs an operation (get, query, post, put, patch, delete)',
    'path "/api/rpc/six": get and post have the same operationId "six": only its main method',
  ]) {
    assert.ok(message.includes(expected), `missing: ${expected}\n${message}`);
  }

  // Dev mode: its route is compared with the spec, unlike the framework's generic /api/rpc/:name.
  assert.deepEqual(
    compareRoutes(spec, [
      { method: 'POST', path: '/api/rpc/:name' },
      { method: 'POST', path: '/api/rpc/hello' },
      { method: 'POST', path: '/api/rpc/goodbye' },
    ]),
    ['route POST /api/rpc/goodbye is not described in the project spec (openapi.yaml)'],
  );
});

test('not YAML, or not an object', () => {
  assert.match(problems('paths: [unclosed'), /not valid YAML/);
  assert.match(problems('- a list'), /must be a YAML object/);
});

test('routes and the spec compared: undescribed routes, operations without a route', () => {
  const spec = loadProjectSpec(project(VALID), fixedSpec());
  const warnings = compareRoutes(spec, [
    { method: 'ALL', path: '*' }, // middleware
    { method: 'GET', path: '/^\\/report/', pattern: /^\/report/ }, // no path to describe
    { method: 'GET', path: '/api/auth/get-session' }, // the framework's
    { method: 'GET', path: '/custom/things/:thingId' }, // described, another parameter name
    { method: 'POST', path: '/custom/things' },
  ]);
  assert.deepEqual(warnings, ['route POST /custom/things is not described in the project spec (openapi.yaml)']);
  assert.deepEqual(compareRoutes(spec, []), [
    'the project spec describes GET /custom/things/{…}, but no route answers it',
  ]);
  assert.deepEqual(compareRoutes(null, [{ method: 'GET', path: '/custom/x' }]), [
    'route GET /custom/x is not described in the project spec (openapi.yaml)',
  ]);
});
