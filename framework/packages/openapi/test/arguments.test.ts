/** A schema of the project's openapi.yaml that can't check anything is refused when the backend starts. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { argumentsCheck } from '../src/arguments.ts';
import type { ProjectSpec } from '../src/project.ts';
import { fixedSpec } from '../src/routes.ts';

const spec = (schema: unknown): ProjectSpec => ({
  paths: { '/custom/x': { post: { requestBody: { content: { 'application/json': { schema } } } } } },
  components: { schemas: {}, responses: {} },
  tags: [],
});
const check = (schema: unknown) => argumentsCheck('openapi.yaml', spec(schema), fixedSpec());

test('an invalid schema is refused, with its operation', () => {
  assert.throws(
    () => check({ type: 'text' }),
    /invalid project spec openapi\.yaml:\n  - POST \/custom\/x: the schema of its body: /,
  );
  // The formats of `unobase types`; the framework's schemas.
  check({ type: 'object', properties: { at: { type: 'string', format: 'local-date-time' } } });
  check({ $ref: '#/components/schemas/User' });
});
