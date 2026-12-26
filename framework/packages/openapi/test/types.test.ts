/** The types of a project's own endpoints (docs/database/openapi.md, "Custom endpoints"), from its openapi.yaml. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { stringify } from 'yaml';

import { endpointTypes } from '../src/types.ts';

let folder: string;
before(() => void (folder = mkdtempSync(join(tmpdir(), 'unobase-endpoints-'))));
after(() => rmSync(folder, { recursive: true, force: true }));

/** As the database's types name them. */
const database = (name: string) => (name === 'public.things' ? "Database['public']['Tables']['things']['Row']" : null);

function typesOf(spec: object): string {
  const file = join(folder, 'openapi.yaml');
  writeFileSync(file, stringify(spec));
  return endpointTypes(file, 'Api', database);
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: object) => ({ content: { 'application/json': { schema } } });

test('the endpoint map and the schemas of a project spec', () => {
  const source = typesOf({
    paths: {
      '/custom/notes': {
        get: {
          tags: ['custom'],
          operationId: 'notes',
          summary: 'My notes',
          parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer' } }],
          responses: { '200': { description: 'ok', ...json({ type: 'array', items: ref('Note') }) } },
        },
        post: {
          tags: ['custom'],
          operationId: 'createNote',
          requestBody: json({ type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }),
          responses: { '201': { $ref: '#/components/responses/Created' }, '401': { $ref: '#/components/responses/Unauthorized' } },
        },
      },
      '/custom/notes/{id}': {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        delete: { tags: ['custom'], operationId: 'deleteNote', responses: { '204': { description: 'Deleted' } } },
        put: {
          tags: ['custom'],
          operationId: 'uploadNote',
          requestBody: { content: { 'multipart/form-data': { schema: {} } } },
          responses: { '200': { description: 'ok', ...json(ref('NoteOrError')) } },
        },
      },
    },
    components: {
      schemas: {
        Note: {
          type: 'object',
          description: 'A note.',
          properties: {
            id: { type: 'string', format: 'uuid' },
            text: { type: ['string', 'null'] },
            at: { type: 'string', format: 'date-time', description: 'When.' },
            price: { type: 'number' },
            'odd name': { enum: ['plain', "it's"] },
            meta: { type: 'object', additionalProperties: { type: 'integer' } },
            owner: ref('User'),
            things: { type: 'array', items: { anyOf: [ref('public.things'), { type: 'null' }] } },
          },
          required: ['id', 'text'],
        },
        NoteOrError: { oneOf: [ref('Note'), ref('Error')] },
      },
      responses: { Created: { description: 'ok', ...json(ref('Note')) } },
    },
    tags: [{ name: 'custom' }],
  });
  assert.equal(
    source,
    `/** A note. */
export interface Note {
  id: string;
  text: string | null;
  /** When. */
  at?: string;
  price?: number;
  'odd name'?: 'plain' | 'it\\'s';
  meta?: Record<string, number>;
  owner?: import('@unobase/client').User;
  things?: (Database['public']['Tables']['things']['Row'] | null)[];
}

export type NoteOrError = Note | { error: string; message: string; constraint?: string };

/** The project's own endpoints (the backend's openapi.yaml), to type the client: createClient<Database, …>. */
export interface Api {
  /** My notes */
  'GET /custom/notes': { path: '/custom/notes' | \`/custom/notes?\${string}\`; body: never; returns: Note[] };
  'POST /custom/notes': { path: '/custom/notes'; body: { text: string }; returns: Note };
  'PUT /custom/notes/{id}': { path: \`/custom/notes/\${string}\`; body: FormData; returns: NoteOrError };
  'DELETE /custom/notes/{id}': { path: \`/custom/notes/\${string}\`; body: never; returns: void };
}
`,
  );
});

test("a function moved to code: its arguments are its body's, or its query string's", () => {
  const answers = { responses: { '200': { description: 'ok', ...json({ type: 'integer' }) } } };
  const source = typesOf({
    paths: {
      '/api/rpc/total': {
        get: {
          tags: ['functions'],
          operationId: 'total',
          parameters: [
            { name: 'day', in: 'query', required: true, schema: { type: 'string', format: 'date' } },
            { name: 'kinds', in: 'query', schema: { type: 'array', items: { type: 'string' } } },
          ],
          ...answers,
        },
        post: { tags: ['functions'], operationId: 'total.post', requestBody: json({ type: 'object', properties: { day: { type: 'string' } } }), ...answers },
      },
      '/api/rpc/now': { get: { tags: ['functions'], operationId: 'now', ...answers } },
    },
  });
  assert.match(source, /'GET \/api\/rpc\/total': \{ path: [^;]+; body: \{ day: string; kinds\?: string\[\] \}; returns: number \};/);
  assert.match(source, /'POST \/api\/rpc\/total': \{ path: '\/api\/rpc\/total'; body: \{ day\?: string \}; returns: number \};/);
  assert.match(source, /'GET \/api\/rpc\/now': \{ path: '\/api\/rpc\/now'; body: never; returns: number \};/);
});

test("a type the database doesn't have, or no file: said", () => {
  assert.throws(() => typesOf({ paths: {}, components: { schemas: { Note: { type: 'array', items: ref('public.thing') } } } }), {
    message: `${join(folder, 'openapi.yaml')}: #/components/schemas/public.thing: no table, view, composite type or enum of the project's database`,
  });
  assert.throws(() => endpointTypes(join(folder, 'none.yaml'), 'Api', database), { message: `no spec at ${join(folder, 'none.yaml')}` });
});
