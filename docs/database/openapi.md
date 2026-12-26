# OpenAPI

> Status: built: the fixed spec checked by the API tests, the function spec with Swagger UI in dev mode, your own endpoints' spec, and generated TypeScript types.

**Try it:** `unobase up`, then `nx run demo-backend:serve`, and open **http://localhost:10101/api/docs** (or the "API documentation" link in the demo app, `demo-frontend:serve`). Log in with `POST /api/auth/sign-up/email` or `/api/auth/sign-in/email` in Swagger UI: the session cookie is set and the next calls are logged in.

Unobase describes its HTTP API with **OpenAPI 3.2** (3.1 with, among others, the `QUERY` method), and shows it with **Swagger UI**, in **dev mode only** ([Dev mode and environment](../get-started/configuration.md#dev-mode-and-environment)).

See also: [architecture.md](../contributing/architecture.md) (rule 1: a written specification) · [backend.md](../get-started/backend.md) · [client.md](../get-started/client.md)

## Why not generate it from the code

Tools that build the document from the route code don't work for Unobase:

- **RPC is one generic route.** Every SQL function goes through `POST /api/rpc/{function}`, so such a tool would show "any name, any JSON": no functions, no arguments, no results.

The API comes from places that are not route code, so the document comes from them:

| Part | Endpoints | Source |
|---|---|---|
| **Fixed** | `/api/auth/*`, `/api/storage/*`, `/api/realtime/*`, `/api/admin/*`, `/api/health` | A hand-written spec in the framework: `framework/packages/openapi/spec/openapi.yaml` |
| **Better Auth's others** | The rest of `/api/auth/*`: passkeys, two-factor, sessions… and your [plugins](../auth/plugins.md)' | Better Auth's own description of them |
| **Functions** | `POST /api/rpc/<name>`, one per exposed SQL function | Generated from the PostgreSQL catalog, per project |
| **Custom endpoints** | The project's own routes, e.g. `/api/...` | A hand-written spec in the backend: `backend/openapi.yaml` |

## The fixed spec: `framework/packages/openapi/spec/openapi.yaml`

- Written by hand. It is the **written specification** planned by rule 1 in [architecture.md](../contributing/architecture.md#the-specification): paths, request and response JSON, status codes and error codes (`{"error": code, "message": message}`).
- The backend reads it from the framework folder (the npm package has a copy in its `spec/`).
- **Its error codes**, machine-readable: `ErrorCode` (components.schemas) lists every code the framework's endpoints answer; a project's own endpoints may add theirs. The live channels' protocol (`GET /api/realtime/socket`, which OpenAPI doesn't describe) is there as JSON Schemas: `LiveClientMessage`, `LiveServerMessage` and `LiveErrorCode`.
- **Checked against the code:** `framework/packages/openapi/test/contract.test.ts` fails when a feature serves a route the spec doesn't have, sends an error code `ErrorCode` doesn't list (or the list has one nothing sends), or the socket gets a message or a code its schemas don't have.
- **Contract tests:** the Playwright API tests check every response against it, so the spec and the backend can't drift apart without CI failing. How (`projects/demo/e2e/tests/contract.ts`):
  - The test clients (`anonymousClient()`, `signup()` in `helpers.ts`) check each response, so every API test is also a contract test, with no extra code in the tests.
  - The status code must be documented for that path and method, a JSON body must match its schema (objects allow no extra fields), and a response documented without a body must be empty.
  - A path the spec doesn't describe must answer a JSON error, 401 or 404. The project's own routes (`/api/...`) are not checked.
  - `tests/api/contract.spec.ts` tests the checker itself with made-up responses: it must reject an extra field, a wrong format, an undocumented status, a non-JSON body and so on.
- **Every error is `{"error", "message"}`,** also for errors that happen before an endpoint is chosen: an unknown path (404 `not_found`), a malformed JSON body (400 `invalid_body`), a file id that isn't a UUID (400 `invalid_input`), an upload without a file (400 `missing_file`) and an upload that is too large (413 `payload_too_large`).

## The function spec: generated from PostgreSQL

The backend already reads the exposed functions from the catalog ([FunctionRegistry](../get-started/backend.md)). The same information becomes one OpenAPI path per function:

```sql
COMMENT ON FUNCTION fn.create_project(text) IS 'Creates a project owned by the current user.';
```

becomes:

```yaml
/api/rpc/create_project:
  post:
    operationId: create_project
    description: Creates a project owned by the current user.
    requestBody:
      content:
        application/json:
          schema:
            type: object
            properties: { project_name: { type: string } }
            required: [project_name]          # arguments without a SQL default
            additionalProperties: false       # unknown arguments are rejected (400)
    responses:
      '200':
        content:
          application/json:
            schema: { $ref: '#/components/schemas/public.projects' }
      '400': { $ref: '#/components/responses/FunctionBadRequest' }
      '403': { $ref: '#/components/responses/Forbidden' }
```

- **Which functions:** exactly the ones exposed at `/api/rpc` (same rules: `fn` schema, no overloads, named input arguments only, of real types, not from an extension).
- **Descriptions:** `COMMENT ON FUNCTION` and `COMMENT ON COLUMN`, so SQL files document the API.
- **Results:** a scalar, a row (`RETURNS public.projects`: an object with the table's columns) or a list (`SETOF`: an array). Row types become shared schemas under `components.schemas`, named after the type. `RETURNS TABLE (a int, b text)`: an array of objects, described inline (each column may be null: a function's columns can't be declared NOT NULL, unless a [hint](#hints) says so); of one column, an array of its values.
- **Written in SQL, once.** The backend passes the names of its exposed functions to one SQL query, shipped with the framework (`framework/packages/openapi/spec/openapi-functions.sql`), that builds the JSON from the catalog. The type mapping exists only once, in SQL.
- **How the backend gets the files:** the openapi feature reads them from its own `spec/` folder (`framework/packages/openapi/spec`), which its npm package carries.
- **Errors:** every function path refers to shared responses of the fixed spec: `FunctionBadRequest` (400), `Forbidden` (403), `FunctionNotFound` (404), `FunctionConflict` (409), `PayloadTooLarge` (413) and `InternalError` (500).

### PostgreSQL to JSON Schema

The JSON the backend sends (`to_jsonb`):

| PostgreSQL | JSON Schema |
|---|---|
| `text`, `varchar`, `char` | `string` |
| `uuid` | `string`, `format: uuid` |
| `timestamptz`, `timestamp` | `string`, `format: date-time` |
| `date` | `string`, `format: date` |
| `smallint`, `integer`, `bigint` | `integer` |
| `numeric`, `real`, `double precision` | `number` |
| `boolean` | `boolean` |
| `json`, `jsonb` | any value (no `type`) |
| `T[]` | `array` of `T` |
| enum type | A `$ref` to a shared schema, `string` with `enum: [...]` (its values in order) and its comment |
| table or composite type | `object`, a `$ref` to its shared schema |
| anything else | `string` (the text form) |

A column is required in the result when it is `NOT NULL`; otherwise its schema also allows `null`. Function results allow `null` (a SQL function can always return null).

### Hints

PostgreSQL can't say everything the types need. A composite type's fields can't be `NOT NULL`, nor can the columns of `RETURNS TABLE`, and a `jsonb` value has no shape. Without more, the generated types are `| null` everywhere and `unknown` for JSON, and the frontends fill in with `!` and casts.

Hints say the rest, in the comments that already describe the API, each on a line of its own:

```sql
-- A composite type: every field is never null (@not-null), or only those listed.
COMMENT ON TYPE public.order_line IS E'An order, with its product.\n@not-null id, product_name, quantity, status';

-- A json/jsonb column (of a table or a composite type): the JSON Schema of its values.
COMMENT ON COLUMN public.profiles.links IS E'Their links.\n@schema {"type": "array", "items": {"type": "string"}}';

-- A function: its RETURNS TABLE columns (@not-null), a column's JSON (@schema col), or its json/jsonb result (@schema).
COMMENT ON FUNCTION fn.all_orders() IS E'Admins: the orders.\n@not-null\n@schema lines {"type": "array", "items": {"type": "object", "properties": {"product": {"type": "string"}}, "required": ["product"]}}';
COMMENT ON FUNCTION fn.settings() IS E'The settings.\n@schema {"type": "object", "properties": {"theme": {"type": "string"}}, "required": ["theme"]}';

-- A function that answers one row, or none (@nullable): its type is ProjectRow | null.
COMMENT ON FUNCTION fn.find_project(uuid) IS E'One of my projects.\n@nullable';
```

- **`@method get, post`** on a function: the methods it answers ([backend.md](../get-started/backend.md#methods-method)). Each is an operation of its path: the first with the function's name as operationId, the others `<name>.<method>` (no SQL function's name has a dot, so it can't be another function's); `GET`'s arguments are query parameters, `QUERY`'s (an operation since OpenAPI 3.2) a body like the other methods'. The generated types take a function from its main operation, and name its methods for `client.rpc`.
- **`@public`** on a function: visitors may call it, without a login ([backend.md](../get-started/backend.md#who-may-call-public)). Its operations' `security` allows no session; the others' don't, and answer a 401.
- **`@max-body-size-kb 10240`** on a function: the largest body it takes, instead of `backend.max-body-size-kb` ([backend.md](../get-started/backend.md#a-limit-of-its-own-max-body-size-kb)). Its operations with a body say `x-max-body-size-kb`.
- **`@nullable`** on a function that returns one row or one value: it may be null. For the [types](types.md), which leave the `null` out of the others' results; this document says it of every function, and marks this one with `x-nullable`.
- **A promise** (`@not-null`, `@schema`; the backend applies `@method`, `@public` and `@max-body-size-kb`). The document and the types trust the hint: PostgreSQL doesn't hold the function to it.
- **A promise not kept is said in dev mode**, in the backend's log, with the `openapi()` feature: once for each problem, when `/api/rpc` answers something else than the function's type. The answer itself is production's, where nothing is checked.

  ```
  Unobase: fn.all_orders doesn't answer what its types say: 0.status must be string, got null. Fix the function, or its hints (docs/database/openapi.md)
  Unobase: fn.find_project doesn't answer what its types say: the result must be object, got null. Fix the function, or say @nullable in its comment (docs/database/openapi.md)
  ```

  `0.status` is the column `status` of the first row. What the types say without a hint is checked too: a null in an array (`array_agg` over a `LEFT JOIN`), or in a row's `NOT NULL` column. A `"format"` in a `@schema` isn't.
- **Removed from the descriptions:** the hint lines don't show in the document.
- **A `@schema` that isn't JSON** (it must fit on its line) becomes `{}` with a description saying so: the document still builds, and `unobase types --check` shows the change.
- **Where:** `COMMENT ON` is plain SQL. For a type created in a migration, put the comment in a repeatable file next to the functions that answer it (the examples do: `projects/shop/unobase/db/functions`), so changing it needs no new migration.

## Served in dev mode only

| | Dev mode on | Dev mode off |
|---|---|---|
| `GET /api/openapi.json` | The fixed spec of the backend's features, Better Auth's other endpoints and the function spec | 404 `not_found`, logged in or not |
| `GET /api/docs` | Swagger UI | 404 `not_found`, logged in or not |

- **Why not in prod:** the list of functions and their arguments tells an attacker what to try. The API is still documented: in the repository (the fixed spec, the SQL files) and in dev.
- **Only what the backend has:** the endpoints of a feature that isn't in its `features` are left out, and so are the auth endpoints of the other `auth.mode`.
- **Better Auth's endpoints:** each plugin has its section, `auth: organization`, and Better Auth's schemas start with `auth.` (`auth.User`). Those the fixed spec has stay as it describes them.
- **Up to date:** the document is built on every request, from the current function list, which dev mode reloads after `unobase migrate` (within a second). Reload the Swagger UI page to see a new or changed function.
- **Open paths:** both paths need no login, so with dev mode off the backend answers 404 to everyone, rather than 401 to anonymous callers.
- **Trying requests:** Swagger UI runs on the backend's origin, so `POST /api/auth/sign-in/email` from Swagger UI sets the session cookie and the next requests are logged in. Bearer tokens work too (`Authorization: Bearer …`, the login's `set-auth-token` header).
- **Swagger UI files:** loaded from a CDN, at a pinned version (5.36.0, which reads OpenAPI 3.2), by a small HTML page. No dependency in the backend, and only in dev mode. (The page needs internet access.)

## TypeScript types

The project's types are generated from this document, built with every table and type of the project: `unobase types`, one set for the frontend and the backend, with the values map the client reads results with. See [types.md](types.md).

## Custom endpoints: the project's own spec

> An RPC function moved to code is described here too, at `/api/rpc/<name>`: see [sql-to-node.md](../get-started/sql-to-node.md#2-describe-it).

A project's own routes (like `/api/project-stats` in the demo) are described in a file of the project, **written by hand, API first**: the file says what the endpoints do, and the code follows it, like the framework's own `framework/packages/openapi/spec/openapi.yaml`. One description for the document, the client types and the contract tests.

```yaml
# projects/demo/backend/openapi.yaml
paths:
  /api/project-stats:
    get:
      tags: [custom]
      operationId: projectStats
      summary: How many projects I have
      responses:
        '200':
          description: The counts
          content:
            application/json:
              schema: { $ref: '#/components/schemas/ProjectStats' }
        '401': { $ref: '#/components/responses/Unauthorized' }   # the framework's responses can be used
components:
  schemas:
    ProjectStats:
      type: object
      properties: { projectCount: { type: integer } }
      required: [projectCount]
      additionalProperties: false
```

- **Where:** the backend's `openapi.yaml`, next to its `src/` (`backend/openapi.yaml`), found through `openapi.file` (its `main.ts` sets it: `defaults` of `mountUnobase`). It describes the routes of that backend's code, so each backend of a project has its own; `unobase types --endpoints <Type> --spec <file>` reads the one you name (or `unobase.yaml`'s `types.spec`). Optional: without the file, a backend simply has no documented custom endpoints.
- **What it may contain:** `paths`, `components.schemas`, `components.responses` and `tags`; anything else is an error. It may refer to the framework's components (`#/components/responses/Unauthorized`, `#/components/schemas/User`…), to its own, and to the database's tables, views, composite types and enums, by their SQL names: `#/components/schemas/public.projects`.
- **Merged into `/api/openapi.json`** (dev mode), after the fixed spec and the functions. Read again on every request, like the functions: an edit shows after a reload of Swagger UI.
- **Rules, checked when the backend starts (both modes) and the backend refuses to start otherwise:**
  - Paths must not be the framework's: nothing under `/api/auth`, `/api/rpc`, `/api/storage`, `/api/realtime` or `/api/admin`, nor `/api/health`, `/api/openapi.json` or `/api/docs`. A path of the fixed spec can't be redefined.
  - Schema and response names must not be the framework's (`User`, `Error`, `Unauthorized`…) and must be simple names (`^[A-Za-z][A-Za-z0-9_]*$`), so they can't collide with the functions' row types (`public.projects`).
  - Every `$ref` must point to a component that exists (the project's or the framework's), or to a type the database has.
- **Code and spec in step (dev mode):** at startup the backend compares its routes with the file and logs a warning for a route of the project the file doesn't describe, and for a described operation without a route. Only a warning: the file is the contract, the [check of the arguments](#arguments-checked) and the contract tests catch real differences.

### Arguments, checked

**The backend checks every call to a described route against the file, before your code runs**, in both modes: what you wrote for the types also protects the route, as PostgreSQL's types do for a SQL function. A wrong call gets a 400:

```json
{ "error": "invalid_input", "message": "quantity must be integer" }
```

| The call | The 400's `error` |
|---|---|
| A required one is absent | `missing_argument` |
| One the description doesn't have, with `additionalProperties: false` | `unknown_argument` |
| A wrong type, format, minimum, `enum`…, or a body that isn't valid JSON | `invalid_input` |
| A body that isn't an object | `invalid_body` |

A body sent as another type than the described ones is a 415 `unsupported_type`.

- **What is checked:** the JSON body, the query string and the parts of the path (`{id}`), by their schemas (JSON Schema, `format`s included). The headers, the cookies and the other bodies (a form, a file) are your route's to check.
- **Your route reads the body as usual,** whole, as it was sent. Nothing is converted, no `default` is filled in: a query parameter is still a text.
- **A JSON body is sent as JSON:** `Content-Type: application/json`, in UTF-8 and not compressed (no `Content-Encoding`). Your framework would read another one in its own way, which the check can't know.
- **The address is written as the file writes it.** `/api/./orders` or `/api/orders#x` get a 400; so does one that two described paths could answer, `/api/orders/LAST` next to `/api/orders/{id}`.
- **The login comes first:** a visitor gets a 401 and learns nothing of the arguments.
- **In the query string,** one the file doesn't describe is ignored (a link's `utm_source`), but refused for a function moved to code (`/api/rpc/<name>`), as in SQL. A list is a repeated parameter: `?tags=a&tags=b`; an empty one is `?tags=`, as the client sends it, and your route reads `''`.
- **A route the file doesn't describe isn't checked:** the dev mode's warning below names it. One exception stops the startup, in both modes: a `/api/orders/export` left out next to a described `/api/orders/{id}`, as its calls would be checked as an `{id}`. Describe it. For a route of every method (`app.all`) it is only a warning, as Hono doesn't tell it from a middleware. (The routes of another Express app, mounted in yours, are hidden from this.)
- **After a change of the file, restart the backend:** it reads the schemas when it starts, and refuses to start if one is invalid.
- **The body's size:** a JSON body over `backend.max-body-size-kb` gets a 413 `payload_too_large`, as at `/api/rpc`. A route can have its own limit, larger or smaller, next to its `operationId`; a wrong one stops the startup. Your framework's own limit comes after, and a larger one must be raised there too ([backend.md](../get-started/backend.md#frameworks)).

```yaml
paths:
  /api/import-orders:
    post:
      operationId: importOrders
      x-max-body-size-kb: 10240   # 10 MB
```

### Typed calls in the client

`unobase types` also reads the file and writes an endpoint map next to the function map ([types.md](types.md)):

```ts
// types.ts (generated)
export interface ProjectStats {
  projectCount: number;
}

/** The project's own endpoints (the backend's openapi.yaml), to type client.get/post/put/patch/delete. */
export interface DemoEndpoints {
  'GET /api/project-stats': { path: '/api/project-stats'; body: never; returns: ProjectStats };
  'GET /api/projects/{id}': { path: `/api/projects/${string}`; body: never; returns: ProjectSummary };
}
```

```ts
const client = createClient<DemoFunctions, DemoEndpoints>({ values });
const stats = await client.get('/api/project-stats');        // ProjectStats
const project = await client.get(`/api/projects/${id}`);      // ProjectSummary: path parameters match ${string}
await client.post('/api/other', { … });                       // the body is typed too
await client.get<Other>('/anything/else');                       // paths not in the map: as before
```

- **Path parameters** (`{id}`) become `${string}` in a template literal type; an operation with query parameters also accepts `?…` after the path.
- **Types:** each schema of the file becomes an interface named after it; inline schemas become inline types. The generator handles the JSON Schema a hand-written spec usually has: `type` (also `[x, 'null']`), `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, `anyOf`/`oneOf`, `$ref`. A `$ref` to a framework schema uses the client's own type (`User`, `StoredFile`).
- **Dates in your spec:** the format says what the client reads: `format: date-time` a `Temporal.Instant`, for a value with an offset (`timestamptz`), `local-date-time` a `Temporal.PlainDateTime` (a `timestamp`, no time zone: as `date-time`, its text has no offset and the client's read fails), `date`, `time`, `duration`. `int64` is a `bigint`'s number, `decimal` a `numeric`'s exact text.
- **Results:** the JSON schema of the first 2xx response (`void` without a body); request bodies: `application/json` (a `multipart/form-data` body is typed `FormData`).
- **CI:** `types-check` covers the endpoint map too, and the values map reads its results' dates (`'GET /api/stats': { since: 'instant' }`).

### Contract tests

The Playwright checker (`projects/demo/e2e/tests/contract.ts`) merges the project's file into the spec it checks against: `/api/...` responses are checked like the framework's. A path described nowhere still has to answer a JSON 401 or 404.

## Tests of the document

`framework/packages/openapi/test/openapi.it.ts` tests the document, and checks real results of the demo functions against the generated schemas. `docs.it.ts` opens `/api/docs` in Chromium: Swagger UI renders the 3.2 document, a `QUERY` operation included, so a change of Swagger UI's version or the spec's can't break the page silently.
