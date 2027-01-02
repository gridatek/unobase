# OpenAPI

> Status: built: the fixed spec checked by the API tests, and the function spec, with Swagger UI in dev mode.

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

**Your own routes aren't in it:** your framework's tools describe them if you want it (`@hono/zod-openapi`, `@fastify/swagger`, `@nestjs/swagger`…), at an address of yours.

## The fixed spec: `framework/packages/openapi/spec/openapi.yaml`

- Written by hand. It is the **written specification** planned by rule 1 in [architecture.md](../contributing/architecture.md#the-specification): paths, request and response JSON, status codes and error codes (`{"error": code, "message": message}`).
- **Its error codes**, machine-readable: `ErrorCode` (components.schemas) lists every code the framework's endpoints answer, and `Error` takes no other, but a SQL function's own `ERRCODE`; your own routes may have theirs, and a [plugin](../auth/plugins.md) that refuses a call has its own. Realtime's messages (`GET /api/realtime/socket`, a WebSocket, which OpenAPI doesn't describe) are there as JSON Schemas: `RealtimeClientMessage`, `RealtimeServerMessage` and `RealtimeErrorCode`.
- **Checked against a running backend,** in the integration tests:
  - Its routes and their methods, both ways, in default mode, in external mode and as a login server; a body too large, refused by every operation that takes one (`framework/packages/openapi/test/openapi.it.ts`).
  - The errors of the framework's routes, their codes included, and each realtime message sent or received, with no extra field: in every test that uses `@unobase/testing` (`contract.ts`). What `@unobase/client` sends: `framework/packages/auth/test/client.it.ts`.
- **Contract tests:** the Playwright API tests check every response against it, so the spec and the backend can't drift apart without CI failing. How (`projects/demo/e2e/tests/contract.ts`):
  - The test clients (`anonymousClient()`, `signup()` in `helpers.ts`) check each response, so every API test is also a contract test, with no extra code in the tests.
  - The status code must be documented for that path and method, a JSON body must match its schema (objects allow no extra fields), and a response documented without a body must be empty.
  - A path the spec doesn't describe must answer a JSON error, 401 or 404.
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
- **Results:** a scalar, a row (`RETURNS public.projects`: an object with the table's columns) or a list (`SETOF`: an array). Row types become shared schemas under `components.schemas`, named after the type. `RETURNS TABLE (a int, b text)`: an array of objects, described inline (each column may be null: a function's columns can't be declared NOT NULL, unless a [hint](#hints) says so), of one column too.
- **Written in SQL, once.** The backend passes the names of its exposed functions to one SQL query, shipped with the framework (`framework/packages/openapi/spec/openapi-functions.sql`), that builds the JSON from the catalog. The type mapping exists only once, in SQL.
- **How the backend gets the files:** here, the openapi feature reads its `spec/` folder (`framework/packages/openapi/spec`). Its npm package has their text in its code, so an app [built into one folder](../deploy/README.md#one-folder-the-pages-and-the-api-together) has them too.
- **Errors:** every function path refers to shared responses of the fixed spec: `FunctionBadRequest` (400), `Forbidden` (403), `FunctionNotFound` (404), `FunctionConflict` (409), `PayloadTooLarge` (413) and `InternalError` (500).

### PostgreSQL to JSON Schema

The JSON the backend sends (`to_jsonb`):

| PostgreSQL | JSON Schema |
|---|---|
| `text`, `varchar`, `char` | `string` |
| `uuid` | `string`, `format: uuid` |
| `timestamptz` | `string`, `format: date-time` |
| `timestamp` | `string`, `format: date-time-local` |
| `date` | `string`, `format: date` |
| `smallint`, `integer`, `bigint` | `integer` |
| `numeric`, `real`, `double precision` | `number` |
| `boolean` | `boolean` |
| `json`, `jsonb` | any value (no `type`) |
| `T[]` | `array` of `T` |
| enum type | A `$ref` to a shared schema, `string` with `enum: [...]` (its values in order) and its comment |
| table or composite type | `object`, a `$ref` to its shared schema |
| anything else | `string` (the text form) |

A column is required in the result when it is `NOT NULL`; otherwise its schema also allows `null`. A function's result has no `null` here, as in the [types](types.md#what-may-be-null), though a SQL function can always answer it.

### Hints

PostgreSQL can't say everything. A composite type's fields can't be `NOT NULL`, nor can the columns of a view or of `RETURNS TABLE`, and a `jsonb` value has no shape.

Hints say the rest, in the comments that already describe the API, each on a line of its own:

```sql
-- A composite type: every field is never null (@notNull), or only those listed.
COMMENT ON TYPE public.address IS E'Where to send it.\n@notNull street, city';

-- A view's column.
COMMENT ON COLUMN public.order_lines.total_cents IS '@notNull';

-- A json/jsonb column (of a table or a composite type): the JSON Schema of its values.
COMMENT ON COLUMN public.profiles.links IS E'Their links.\n@schema {"type": "array", "items": {"type": "string"}}';

-- A function: its RETURNS TABLE columns (@notNull), a column's JSON (@schema col), or its json/jsonb result (@schema).
COMMENT ON FUNCTION fn.all_orders() IS E'Admins: the orders.\n@notNull\n@schema lines {"type": "array", "items": {"type": "object", "properties": {"product": {"type": "string"}}, "required": ["product"]}}';
COMMENT ON FUNCTION fn.settings() IS E'The settings.\n@schema {"type": "object", "properties": {"theme": {"type": "string"}}, "required": ["theme"]}';
```

- **`@notNull`** on a view's column or a function is also what Supabase's generator reads for the [types](types.md#what-may-be-null). It doesn't read a composite type's, nor `@schema`.
- **`@method get, post`** on a function: the methods it answers ([backend.md](../get-started/backend.md#methods-method)). Each is an operation of its path: the first with the function's name as operationId, the others `<name>.<method>` (no SQL function's name has a dot, so it can't be another function's); `GET`'s arguments are query parameters, `QUERY`'s (an operation since OpenAPI 3.2) a body like the other methods'.
- **`@public`** on a function: visitors may call it, without a login ([backend.md](../get-started/backend.md#who-may-call-public)). Its operations' `security` allows no session; the others' don't, and answer a 401.
- **`@max-body-size-kb 10240`** on a function: the largest body it takes, instead of the backend's `max-body-size-kb` ([backend.md](../get-started/backend.md#a-limit-of-its-own-max-body-size-kb)). Its operations with a body say `x-max-body-size-kb`.
- **`@rate-limit 5/minute`** on a function: how many calls a user or a visitor may make ([backend.md](../get-started/backend.md#how-many-calls-rate-limit)). Its operations say `x-rate-limit`, and have a 429.
- **A promise** (`@notNull`, `@schema`; the backend applies `@method`, `@public`, `@max-body-size-kb` and `@rate-limit`). The document trusts the hint: PostgreSQL doesn't hold the function to it.
- **A promise not kept is said in dev mode**, in the backend's log, with the `openapi()` feature: once for each problem, when `/api/rpc` answers something else than the function's type. The answer itself is production's, where nothing is checked.

  ```
  Unobase: fn.all_orders doesn't answer what its types say: 0.status must be string, got null. Fix the function, or its hints (docs/database/openapi.md)
  Unobase: fn.find_project doesn't answer what its types say: the result must be object, got null. Fix the function, or declare it RETURNS SETOF, an empty array when there is none (docs/database/openapi.md)
  ```

  `0.status` is the column `status` of the first row. What the types say without a hint is checked too: a null in an array (`array_agg` over a `LEFT JOIN`), or in a row's `NOT NULL` column. A `"format"` in a `@schema` isn't.
- **Removed from the descriptions:** the hint lines don't show in the document.
- **A `@schema` that isn't JSON** (it must fit on its line) becomes `{}` with a description saying so: the document still builds.
- **Where:** `COMMENT ON` is plain SQL. For a type created in a migration, put the comment in a repeatable file next to the functions that answer it, so changing it needs no new migration.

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

The project's types come from its database, not from this document: `unobase types` ([types.md](types.md)).

## Tests of the document

`framework/packages/openapi/test/openapi.it.ts` tests the document, and checks real results of the demo functions against the generated schemas. `docs.it.ts` opens `/api/docs` in Chromium: Swagger UI renders the 3.2 document, a `QUERY` operation included, so a change of Swagger UI's version or the spec's can't break the page silently.
