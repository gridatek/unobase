/**
 * The project's own spec (docs/openapi.md, "Custom endpoints"): its rules, the merge into the document, and the
 * warnings comparing it with the app's routes.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { compareRoutes, loadProjectSpec, mergeProjectSpec, ProjectSpecError } from '../src/openapi/project.ts';
import { fixedSpec } from '../src/openapi/routes.ts';

const folders: string[] = [];
after(() => folders.forEach((f) => rmSync(f, { recursive: true, force: true })));

/** A project folder with this openapi.yaml (or none). */
function project(yaml?: string): string {
  const folder = mkdtempSync(join(tmpdir(), 'unobase-api-'));
  folders.push(folder);
  if (yaml !== undefined) writeFileSync(join(folder, 'openapi.yaml'), yaml);
  return folder;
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
  /rpc/hello: { post: { responses: {} } }
  /docs: { get: { responses: {} } }
  custom: { get: { responses: {} } }
  /custom/x: { fetch: {} }
components:
  schemas:
    User: { type: object }
    private.things: { type: object }
  examples: {}
  responses:
    Broken: { $ref: '#/components/schemas/Missing' }
`);
  for (const expected of [
    'unknown key "info"',
    'path "/auth/me" is the framework\'s',
    'path "/rpc/hello" is the framework\'s',
    'path "/docs" is the framework\'s',
    'path "custom" must start with /',
    'path "/custom/x": unknown method "fetch"',
    'schemas name "User" is the framework\'s',
    'schemas name "private.things" must match',
    'unknown component kind "examples"',
    '$ref "#/components/schemas/Missing" points to no schema',
  ]) {
    assert.ok(message.includes(expected), `missing: ${expected}\n${message}`);
  }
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
  assert.deepEqual(warnings, ['route POST /custom/things is not described in the project spec (api/openapi.yaml)']);
  assert.deepEqual(compareRoutes(spec, []), [
    'the project spec describes GET /custom/things/{…}, but no route answers it',
  ]);
  assert.deepEqual(compareRoutes(null, [{ method: 'GET', path: '/custom/x' }]), [
    'route GET /custom/x is not described in the project spec (api/openapi.yaml)',
  ]);
});
