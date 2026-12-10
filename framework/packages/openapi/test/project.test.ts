/**
 * The project's own spec (docs/database/openapi.md, "Custom endpoints"): its rules, the merge into the document, and the
 * warnings comparing it with the app's routes.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { compareRoutes, loadProjectSpec, mergeProjectSpec, namingWarnings, ProjectSpecError } from '../../openapi/src/project.ts';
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
  assert.ok(document.paths!['/auth/me']);
  assert.ok(document.paths!['/custom/things/{id}']);
  assert.ok(document.components!['schemas']!['Thing']);
  assert.ok(document.components!['schemas']!['User']);
  assert.deepEqual(document.tags!.at(-1), { name: 'custom' });
});

test('framework paths, names and unknown refs are refused, all problems at once', () => {
  const message = problems(`
info: { title: nope }
paths:
  /auth/me: { get: { responses: {} } }
  /rpc/hello/more: { post: { responses: {} } }
  /docs: { get: { responses: {} } }
  custom: { get: { responses: {} } }
  /custom/x: { fetch: {} }
components:
  schemas:
    User: { type: object }
    protected.things: { type: object }
  examples: {}
  responses:
    Broken: { $ref: '#/components/schemas/Missing' }
`);
  for (const expected of [
    'unknown key "info"',
    'path "/auth/me" is the framework\'s',
    'path "/rpc/hello/more" is the framework\'s',
    'path "/docs" is the framework\'s',
    'path "custom" must start with /',
    'path "/custom/x": unknown method "fetch"',
    'schemas name "User" is the framework\'s',
    'schemas name "protected.things" must match',
    'unknown component kind "examples"',
    '$ref "#/components/schemas/Missing" points to no schema',
  ]) {
    assert.ok(message.includes(expected), `missing: ${expected}\n${message}`);
  }
});

test('/rpc/<name>: an RPC function moved to code, described like the generated ones', () => {
  const spec = loadProjectSpec(
    project(`
paths:
  /rpc/hello:
    post:
      tags: [functions]
      operationId: hello
      responses: { '200': { description: A greeting, content: { application/json: { schema: { type: string } } } } }
`),
    fixedSpec(),
  )!;
  const document = fixedSpec();
  mergeProjectSpec(document, spec);
  assert.ok(document.paths!['/rpc/hello'], 'it replaces the generated path of the SQL function');
  loadProjectSpec(
    project(`
paths:
  /rpc/read_it:
    get: { tags: [functions], operationId: read_it, responses: {} }
    delete: { tags: [functions], operationId: read_it.delete, responses: {} }
    query: { tags: [functions], operationId: read_it.query, responses: {} }
`),
    fixedSpec(),
  );

  const message = problems(`
paths:
  /rpc/one: { get: { responses: {} } }
  /rpc/two: { post: { operationId: other, responses: {} } }
  /rpc/three: { post: { operationId: three, tags: [custom], responses: {} } }
  /rpc/four: { head: { operationId: four, tags: [functions], responses: {} } }
  /rpc/five: { summary: nothing }
`);
  for (const expected of [
    'path "/rpc/one": one operation, its main method, must have operationId "one"',
    'path "/rpc/one": get: tags must include "functions"',
    'path "/rpc/two": one operation, its main method, must have operationId "two"',
    'path "/rpc/two": post: tags must include "functions"',
    'path "/rpc/three": post: tags must include "functions"',
    'path "/rpc/four" is an RPC function: its methods are get, query, post, put, patch, delete, not head',
    'path "/rpc/five" is an RPC function: it needs an operation (get, query, post, put, patch, delete)',
  ]) {
    assert.ok(message.includes(expected), `missing: ${expected}\n${message}`);
  }

  // Dev mode: its route is compared with the spec, unlike the framework's generic /rpc/:name.
  assert.deepEqual(
    compareRoutes(spec, [
      { method: 'POST', path: '/rpc/:name' },
      { method: 'POST', path: '/rpc/hello' },
      { method: 'POST', path: '/rpc/goodbye' },
    ]),
    ['route POST /rpc/goodbye is not described in the project spec (openapi.yaml)'],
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
    { method: 'GET', path: '/auth/me' }, // the framework's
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

test("JSON names: the project spec's JSON properties not in camelCase, warned about; a form body's fields as their standard names them", () => {
  const spec = loadProjectSpec(
    project(`
paths:
  /custom/orders:
    post:
      operationId: order
      requestBody:
        content:
          application/json: { schema: { type: object, properties: { productId: { type: string }, gift_note: { type: string } } } }
          application/x-www-form-urlencoded: { schema: { type: object, properties: { logout_token: { type: string } } } }
      responses:
        '200': { description: The order, content: { application/json: { schema: { $ref: '#/components/schemas/Order' } } } }
components:
  schemas:
    Order: { type: object, properties: { id: { type: string }, created_at: { type: string }, lines: { type: array, items: { type: object, properties: { unit_price: { type: number } } } } } }
`),
    fixedSpec(),
  );
  assert.deepEqual(namingWarnings(spec), [
    'the project spec (openapi.yaml) names a JSON property gift_note (POST /custom/orders): JSON names are camelCase, giftNote',
    'the project spec (openapi.yaml) names a JSON property created_at (components.schemas.Order): JSON names are camelCase, createdAt',
    'the project spec (openapi.yaml) names a JSON property unit_price (components.schemas.Order): JSON names are camelCase, unitPrice',
  ]);
  assert.deepEqual(namingWarnings(loadProjectSpec(project(VALID), fixedSpec())), []);
  assert.deepEqual(namingWarnings(null), []);
});
