/**
 * The arguments of the project's routes, checked against its openapi.yaml before their code runs (docs/database/openapi.md,
 * "Arguments, checked"). The other frameworks: @unobase/testing, src/frameworks.ts. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

let db: Database;
let server: RunningServer;
let folder: string;
let token: string;
/** How many times the code of a route ran. */
let ran = 0;

const SPEC = `
paths:
  /custom/orders:
    post:
      operationId: order
      requestBody:
        required: true
        content: { application/json: { schema: { $ref: '#/components/schemas/Order' } } }
      responses: { '200': { description: ok } }
    get:
      operationId: orders
      parameters:
        - { name: page, in: query, schema: { type: integer, minimum: 1 } }
        - { name: tags, in: query, schema: { type: array, items: { type: string, enum: [new, paid] } } }
        - { name: paid, in: query, schema: { type: boolean } }
        - { name: shop, in: query, required: true, schema: { type: string } }
      responses: { '200': { description: ok } }
  /custom/orders/{id}:
    parameters: [{ name: id, in: path, required: true, schema: { type: string, format: uuid } }]
    get: { operationId: getOrder, responses: { '200': { description: ok } } }
  /custom/orders/last:
    get: { operationId: lastOrder, responses: { '200': { description: ok } } }
  /custom/note:
    put:
      operationId: note
      requestBody: { content: { application/json: { schema: { type: object, properties: { text: { type: string } } } } } }
      responses: { '200': { description: ok } }
  /custom/upload:
    post:
      operationId: upload
      requestBody: { content: { multipart/form-data: { schema: { type: object } } } }
      responses: { '200': { description: ok } }
  /rpc/from_code:
    get:
      tags: [functions]
      operationId: from_code
      parameters:
        - { name: n, in: query, required: true, schema: { type: integer } }
        - { name: ids, in: query, schema: { type: array, items: { type: integer } } }
      responses: { '200': { description: ok } }
components:
  schemas:
    Order:
      type: object
      properties:
        product: { type: string, minLength: 1 }
        quantity: { type: integer, minimum: 1 }
        note: { type: [string, 'null'] }
        address: { type: object, properties: { city: { type: string } }, required: [city] }
      required: [product]
      additionalProperties: false
`;

before(async () => {
  db = await startDatabase();
  folder = mkdtempSync(join(tmpdir(), 'unobase-arguments-'));
  writeFileSync(join(folder, 'openapi.yaml'), SPEC);
  server = await start({
    env: { ...db.env(), UB_DEV_MODE: 'false', 'openapi.file': join(folder, 'openapi.yaml') },
    handleSignals: false,
    configure: (app) => {
      app.use('/custom/*', async (_c, next) => {
        ran++;
        await next();
      });
      app.post('/custom/orders', async (c) => c.json(await c.req.json()));
      app.get('/custom/orders', (c) => c.json(c.req.query()));
      app.get('/custom/orders/last', (c) => c.json('last'));
      app.get('/custom/orders/:id', (c) => c.json(c.req.param('id')));
      app.put('/custom/note', async (c) => c.json(await c.req.text()));
      app.post('/custom/upload', async (c) => c.json(await c.req.text()));
      app.post('/custom/undescribed', async (c) => c.json(await c.req.json()));
      app.get('/rpc/from_code', (c) => c.json(Number(c.req.query('n'))));
    },
  });
  const signup = await fetch(`http://localhost:${server.port}/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `arguments-${randomUUID()}@example.com`, password: 'correct-horse-battery' }),
  });
  token = ((await signup.json()) as { token: string }).token;
});

after(async () => {
  await server?.close();
  await db?.stop();
  if (folder) rmSync(folder, { recursive: true, force: true });
});

async function call(request: string, body?: unknown, headers: Record<string, string> = {}): Promise<[number, unknown]> {
  const [method, path] = request.split(' ') as [string, string];
  const response = await fetch(`http://localhost:${server.port}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return [response.status, await response.json()];
}

const refused = (error: string, message: string) => [400, { error, message }];

test('a body: as described, it reaches the route whole; else a 400 that says what, and the code never runs', async () => {
  const order = { product: 'tea', quantity: 2, note: null, address: { city: 'Tunis' } };
  assert.deepEqual(await call('POST /custom/orders', order), [200, order]);
  const before = ran;
  const cases: [unknown, string, string][] = [
    [{}, 'missing_argument', 'Missing argument(s): product'],
    [undefined, 'missing_argument', 'Missing argument(s): product'],
    [{ product: 'tea', size: 1, colour: 2 }, 'unknown_argument', 'Unknown argument(s): colour, size'],
    [{ size: 1 }, 'unknown_argument', 'Unknown argument(s): size'],
    [{ product: 5 }, 'invalid_input', 'product must be string'],
    [{ product: '' }, 'invalid_input', 'product must NOT have fewer than 1 characters'],
    [{ product: 'tea', quantity: '2' }, 'invalid_input', 'quantity must be integer'],
    [{ product: 'tea', note: 1 }, 'invalid_input', 'note must be string or null'],
    [{ product: 'tea', address: { city: 1 } }, 'invalid_input', 'address.city must be string'],
    [{ product: 'tea', address: {} }, 'invalid_input', "address must have required property 'city'"],
    [[], 'invalid_body', 'The request body must be a JSON object of named arguments'],
    ['{"product":', 'invalid_input', 'invalid input syntax for type json'],
  ];
  for (const [body, error, message] of cases) {
    assert.deepEqual(await call('POST /custom/orders', body), refused(error, message), JSON.stringify(body));
  }
  // A framework may read another type in its own way: only the described ones.
  assert.deepEqual(await call('POST /custom/orders', order, { 'Content-Type': 'text/plain' }), [
    415,
    { error: 'unsupported_type', message: 'The body must be sent as application/json' },
  ]);
  assert.equal(ran, before);
});

test('an optional body may be left out; another type than JSON is for the route to read', async () => {
  assert.deepEqual(await call('PUT /custom/note'), [200, '']);
  assert.deepEqual(await call('PUT /custom/note', { text: 1 }), refused('invalid_input', 'text must be string'));
  const form = { 'Content-Type': 'multipart/form-data; boundary=x' };
  assert.deepEqual(await call('POST /custom/upload', 'anything', form), [200, 'anything']);
  assert.deepEqual(await call('POST /custom/undescribed', { any: 1 }), [200, { any: 1 }]);
});

test('the query string: its texts read as the described types', async () => {
  assert.equal((await call('GET /custom/orders?shop=a&page=2&paid=true&tags=new&tags=paid'))[0], 200);
  // One value of a list; a parameter the spec doesn't have is ignored (a link's utm_source).
  assert.equal((await call('GET /custom/orders?shop=a&tags=new&utm_source=x'))[0], 200);
  // An empty list, as /rpc reads it.
  assert.equal((await call('GET /custom/orders?shop=a&tags='))[0], 200);
  assert.equal((await call('GET /rpc/from_code?n=2&ids='))[0], 200);
  assert.equal((await call('GET /rpc/from_code?n=2&ids=1&ids='))[0], 400);
  const cases: [string, string, string][] = [
    ['', 'missing_argument', 'Missing argument(s): shop'],
    ['?shop=a&page=x', 'invalid_input', 'page must be integer'],
    ['?shop=a&page=', 'invalid_input', 'page must be integer'],
    ['?shop=a&page=0', 'invalid_input', 'page must be >= 1'],
    ['?shop=a&page=1&page=2', 'invalid_input', 'page must be given once'],
    ['?shop=a&paid=yes', 'invalid_input', 'paid must be boolean'],
    // What Express's extended parser reads as `page`.
    ['?shop=a&page[x]=1', 'invalid_input', 'page[x] must be written page'],
    ['?shop=a&[page]=x', 'invalid_input', '[page] must be written page'],
    ['?shop=a&tags=new&tags=old', 'invalid_input', 'tags.1 must be equal to one of the allowed values: new, paid'],
  ];
  for (const [query, error, message] of cases) {
    assert.deepEqual(await call(`GET /custom/orders${query}`), refused(error, message), query);
  }
  // After a `#`, which fetch would not send: refused, or not seen by the route either.
  const body = await new Promise<string>((resolve, reject) => {
    const options = { port: server.port, path: '/custom/orders?shop=a#&page=x', headers: { Authorization: `Bearer ${token}` } };
    get(options, async (res) => {
      let text = '';
      for await (const chunk of res) text += String(chunk);
      resolve(text);
    }).on('error', reject);
  });
  assert.doesNotMatch(body, /"page"/);
});

test('the parts of the path; another described path that matches is its own', async () => {
  const id = randomUUID();
  assert.deepEqual(await call(`GET /custom/orders/${id}`), [200, id]);
  assert.deepEqual(await call('GET /custom/orders/last'), [200, 'last']);
  for (const path of ['/custom/orders/12', '/custom/orders/1%2F2']) {
    assert.deepEqual(await call(`GET ${path}`), refused('invalid_input', 'id must match format "uuid"'), path);
  }
  // Written otherwise, one framework runs `last`, another `{id}`: neither check is sure to be the route's.
  for (const path of ['/custom/orders/LAST', '/custom/orders/l%61st', '/custom/orders/last/', '/CUSTOM/orders/l%61st']) {
    const [status, body] = await call(`GET ${path}`);
    assert.ok([400, 404].includes(status), `${path}: ${status} ${JSON.stringify(body)}`);
  }
});

test('a route not described, whose calls another description would check, stops the startup', async () => {
  const run = async (...paths: string[]) => {
    const lines: string[] = [];
    const log = console.log;
    console.log = (line: string) => void lines.push(line);
    const other = await start({
      env: { ...db.env(), UB_DEV_MODE: 'false', 'openapi.file': join(folder, 'openapi.yaml') },
      handleSignals: false,
      configure: (app) => {
        for (const path of paths) app.get(path, (c) => c.json(path));
        // Hono doesn't tell a middleware from a route for every method: only a warning.
        app.use('/custom/orders/stats', async (_c, next) => next());
      },
    }).finally(() => (console.log = log));
    await other.close();
    return lines.filter((line) => line.includes('describe '));
  };
  await assert.rejects(
    run('/custom/orders/:id', '/custom/orders/export'),
    /describe GET \/custom\/orders\/export: its calls would be checked as GET \/custom\/orders\/\{id\}/,
  );
  // Another name for the parameter, a route for every address, one of another length: no doubt on whose call it is.
  assert.deepEqual(await run('/custom/orders/:order', '/custom/orders/last', '/custom/orders/:id/lines', '*'), [
    'Unobase: warning: openapi.yaml: describe GET /custom/orders/stats: its calls would be checked as GET /custom/orders/{id}',
  ]);
});

test('a function moved to code refuses an unknown argument of its query string, as SQL does', async () => {
  assert.deepEqual(await call('GET /rpc/from_code?n=2'), [200, 2]);
  assert.deepEqual(await call('GET /rpc/from_code?n=2&zz=1'), refused('unknown_argument', 'Unknown argument(s): zz'));
  assert.deepEqual(await call('GET /rpc/from_code'), refused('missing_argument', 'Missing argument(s): n'));
});

test('a login first: a visitor learns nothing of the arguments', async () => {
  const response = await fetch(`http://localhost:${server.port}/custom/orders`, { method: 'POST', body: '{}' });
  assert.equal(response.status, 401);
});
