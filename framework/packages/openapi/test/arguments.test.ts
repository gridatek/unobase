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

test('x-max-body-size-kb: a number of KB, on an operation with a JSON body', () => {
  const json = { content: { 'application/json': { schema: { type: 'object' } } } };
  const form = { content: { 'multipart/form-data': { schema: { type: 'object' } } } };
  const operations: Record<string, unknown> = {
    ok: { 'x-max-body-size-kb': 10240, requestBody: json },
    unit: { 'x-max-body-size-kb': '10mb', requestBody: json },
    text: { 'x-max-body-size-kb': '5', requestBody: json },
    zero: { 'x-max-body-size-kb': 0, requestBody: json },
    over: { 'x-max-body-size-kb': 102401, requestBody: json },
    form: { 'x-max-body-size-kb': 5, requestBody: form },
    none: { 'x-max-body-size-kb': 5 },
    name: { 'x-max-body-size': 5, requestBody: json },
    inside: { requestBody: { ...json, 'x-max-body-size-kb': 5 } },
  };
  const paths = Object.fromEntries(Object.entries(operations).map(([name, post]) => [`/custom/${name}`, { post }])) as ProjectSpec['paths'];
  const size = 'must be a number of KB (1 to 102400), got:';
  assert.throws(
    () => argumentsCheck('openapi.yaml', { paths, components: { schemas: {}, responses: {} }, tags: [] }, fixedSpec()),
    {
      message: [
        'Unobase: invalid project spec openapi.yaml:',
        `POST /custom/unit: x-max-body-size-kb ${size} "10mb"`,
        `POST /custom/text: x-max-body-size-kb ${size} "5"`,
        `POST /custom/zero: x-max-body-size-kb ${size} 0`,
        `POST /custom/over: x-max-body-size-kb ${size} 102401`,
        "POST /custom/form: x-max-body-size-kb is for a JSON body: another one has only your framework's limit",
        "POST /custom/none: x-max-body-size-kb is for a JSON body: another one has only your framework's limit",
        'POST /custom/name: x-max-body-size is unknown: write x-max-body-size-kb, next to operationId',
        'POST /custom/inside: x-max-body-size-kb is in requestBody: write it next to operationId',
      ].join('\n  - '),
    },
  );
});
