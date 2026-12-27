/**
 * The API's document (openapi.yaml) as the integration tests check it: the errors of a test's backend (server.ts) and
 * the messages of its realtime sockets (socket.ts) are described there, with nothing more. The browser tests check every
 * response (projects/demo/e2e/tests/contract.ts).
 */
import assert from 'node:assert/strict';

import ajv2020 from 'ajv/dist/2020.js';
import ajvFormats from 'ajv-formats';

import { fixedSpec } from '../../openapi/src/routes.ts';

const { schemas } = fixedSpec().components as { schemas: Record<string, { oneOf?: object[]; enum?: string[] }> };
for (const name of ['RealtimeClientMessage', 'RealtimeServerMessage']) {
  schemas[name]!.oneOf = schemas[name]!.oneOf!.map((message) => ({ ...message, additionalProperties: false }));
}
const ajv = new ajv2020.default({ strict: false });
ajvFormats.default(ajv);
ajv.addSchema({ components: { schemas } }, 'openapi');

/** The codes of a realtime `error` message, but those of the project's `onMessage`. */
export const REALTIME_ERROR_CODES: ReadonlySet<string> = new Set(schemas['RealtimeErrorCode']!.enum);

/** Fails when a value isn't as one of the document's schemas says. */
export function assertDocumented(schema: 'Error' | 'RealtimeClientMessage' | 'RealtimeServerMessage', value: unknown): void {
  assert.ok(ajv.getSchema(`openapi#/components/schemas/${schema}`)!(value), `Not in openapi.yaml, ${schema}: ${JSON.stringify(value)}`);
}
