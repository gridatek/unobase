# OpenAPI

> Status: built (all three steps of the [implementation order](#implementation-order)): the fixed spec checked by the API tests, the function spec with Swagger UI in dev mode in both backends, and generated TypeScript types for the client.

**Try it:** `nx run demo:up`, then `nx run demo-backend:serve` (or `demo-backend-node:serve`), and open **http://localhost:10101/docs** (or the "API documentation" link in the demo app, `demo-frontend:serve`). Log in with `POST /auth/signup` or `/auth/login` in Swagger UI: the session cookie is set and the next calls are logged in.

Unobase describes its HTTP API with **OpenAPI 3.1**, and shows it with **Swagger UI**, in **dev mode only** ([Mode and environment](configuration.md#mode-and-environment)).

See also: [architecture.md](architecture.md) (rule 1: a written specification) · [backend.md](backend.md) · [backend-node.md](backend-node.md) · [client.md](client.md)

## Why not springdoc

springdoc, the usual Spring tool, builds the document from the Java controllers. That doesn't work for Unobase:

- **RPC is one generic controller.** Every SQL function goes through `POST /rpc/{function}`, so springdoc would show "any name, any JSON": no functions, no arguments, no results.
- **It only sees Java.** The Node backend has no Spring controllers.

The API comes from two places that are not Java code, so the document comes from them:

| Part | Endpoints | Source |
|---|---|---|
| **Fixed** | `/auth/*`, `/storage/*`, `/actuator/health` | A hand-written spec in the framework: `framework/spec/openapi.yaml` |
| **Functions** | `POST /rpc/<name>`, one per exposed SQL function | Generated from the PostgreSQL catalog, per project |

## The fixed spec: `framework/spec/openapi.yaml`

- Written by hand. It is the **written specification** planned by rule 1 in [architecture.md](architecture.md#multi-language-backends-future): paths, request and response JSON, status codes and error codes (`{"error": code, "message": message}`), for both backends.
- Both backends load it: the Java starter packages it as a resource, the Node backend reads it from the framework folder.
- **Contract tests:** the Playwright API tests check every response against it, and run against both backends, so the spec, Java and Node can't drift apart without CI failing. How (`projects/demo/e2e/tests/contract.ts`):
  - The test clients (`anonymousClient()`, `signup()` in `helpers.ts`) check each response, so every API test is also a contract test, with no extra code in the tests.
  - The status code must be documented for that path and method, a JSON body must match its schema (objects allow no extra fields), and a response documented without a body must be empty.
  - A path the spec doesn't describe must answer a JSON error, 401 or 404. The project's own routes (`/custom/...`) are not checked.
  - `tests/api/contract.spec.ts` tests the checker itself with made-up responses: it must reject an extra field, a wrong format, an undocumented status, a non-JSON body and so on.
- **Every error is `{"error", "message"}`,** also for errors that happen before an endpoint is chosen. The Java backend used to answer some of them with Spring's default error body; it now follows the spec: an unknown path (404 `not_found`), a malformed JSON body (400 `invalid_body`), a file id that isn't a UUID (400 `invalid_input`), an upload without a file (400 `missing_file`) and an upload that is too large (413 `payload_too_large`).

## The function spec: generated from PostgreSQL

The backend already reads the exposed functions from the catalog ([FunctionRegistry](backend-node.md)). The same information becomes one OpenAPI path per function:

```sql
COMMENT ON FUNCTION public.create_project(text) IS 'Creates a project owned by the current user.';
```

becomes:

```yaml
/rpc/create_project:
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
            schema: { $ref: '#/components/schemas/private.projects' }
      '400': { $ref: '#/components/responses/FunctionError' }
      '403': { $ref: '#/components/responses/Forbidden' }
```

- **Which functions:** exactly the ones exposed at `/rpc` (same rules: `public` schema, no overloads, named input arguments only, not from an extension).
- **Descriptions:** `COMMENT ON FUNCTION` and `COMMENT ON COLUMN`, so SQL files document the API.
- **Results:** a scalar, a row (`RETURNS private.projects`: an object with the table's columns) or a list (`SETOF`: an array). Row types become shared schemas under `components.schemas`, named after the type.
- **Written in SQL, once.** The backend passes the names of its exposed functions to one SQL query, shipped with the framework (`framework/spec/openapi-functions.sql`), that builds the JSON from the catalog. Both backends run the same query, so they serve the same document, and the type mapping exists only once.
- **How the backends get the files:** the Java starter packages `framework/spec` in its jar (`unobase/spec/`, set in its `pom.xml`); the Node backend reads them from `framework/spec` next to its source. Both Docker images copy the folder.
- **Errors:** every function path refers to shared responses of the fixed spec: `FunctionBadRequest` (400), `Forbidden` (403) and `InternalError` (500).

### PostgreSQL to JSON Schema

The JSON the backends actually send (`to_jsonb`):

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
| enum type | `string` with `enum: [...]` |
| table or composite type | `object`, a `$ref` to its shared schema |
| anything else | `string` (the text form) |

A column is required in the result when it is `NOT NULL`; otherwise its schema also allows `null`. Function results allow `null` (a SQL function can always return null).

## Served in dev mode only

| | Dev mode | Prod mode |
|---|---|---|
| `GET /openapi.json` | The fixed spec plus the function spec | 404 `not_found`, logged in or not |
| `GET /docs` | Swagger UI | 404 `not_found`, logged in or not |

- **Why not in prod:** the list of functions and their arguments tells an attacker what to try. The API is still documented: in the repository (the fixed spec, the SQL files) and in dev.
- **Up to date:** the document is built on every request, from the current function list, which dev mode reloads after `nx run <project>:migrate` (within a second). Reload the Swagger UI page to see a new or changed function.
- **Open paths:** both paths need no login, so prod mode answers 404 to everyone, rather than 401 to anonymous callers.
- **Trying requests:** Swagger UI runs on the backend's origin, so `POST /auth/login` from Swagger UI sets the session cookie and the next requests are logged in. Bearer tokens work too (`Authorization: Bearer …`).
- **Swagger UI files:** loaded from a CDN, at a pinned version, by a small HTML page. No dependency in either backend, and only in dev mode. (The page needs internet access.)

## TypeScript types for the client

The types of `client.rpc` are generated from the database, so they can't drift from the SQL functions.

**After changing a SQL function or a table it returns:** `nx run demo:migrate`, then **`nx run demo:api-types`**, and commit `projects/demo/frontend/src/app/api-types.ts` with the SQL change.

```ts
// projects/demo/frontend/src/app/api-types.ts (generated)
/** A project, owned by one user. */
export interface Project {
  id: string;
  /** The user who created the project. */
  owner_id: string;
  /** From 1 to 200 characters. */
  name: string;
  created_at: string;
}

export interface DemoFunctions {
  /** Creates a project owned by the logged-in user. */
  create_project: { args: { project_name: string }; returns: Project };
  hello: { args: { name?: string }; returns: string };
  list_my_projects: { args: {}; returns: Project[] };
  // …
}
```

- **How:** `framework/backend-node/src/cli/api-types.ts` connects to the project's local database (after `nx run <project>:up`), builds the document with the Node framework's code (the same as `/openapi.json`), and writes the file. No backend has to be running. The project's Nx target gives it the database settings and the names: `--out`, `--name` (`DemoFunctions`).
- **Used by** the demo frontend (`api.ts` re-exports `DemoFunctions` and `Project`) and the client tests (`projects/demo/e2e/tests/client`). Nothing is written by hand anymore.
- **Committed, and checked by CI:** an E2E job runs `nx run demo:api-types-check` on the migrated database and fails if the file differs. A SQL change without updated types can't be merged.
- **Function results without `null`:** SQL can't declare a function that never returns null, and most never do, so the TypeScript types leave it out (the OpenAPI document keeps it). Columns without `NOT NULL` are `| null`.
- **Names:** one interface per table or composite type a function uses, named after it in the singular (`private.projects` → `Project`, `statuses` → `Status`, simple English rules); when two would collide, the schema goes in front (`PrivateStatus`, `OtherStatus`). The framework's own types (`User`, `StoredFile`) come from `@unobase/client`.
- **A small generator of our own** (`framework/backend-node/src/openapi/types.ts`): the schemas use the small subset above, and the output must have the client's shape (`{ args, returns }` per function), which general OpenAPI generators don't produce.

## Both backends serve the same document

The CI job that runs both backends on one database (`shared-database`) runs in dev mode (`UNOBASE_MODE=dev`, passed through by `compose.yaml`), fetches `/openapi.json` from Java and then from Node, and compares them with `diff` after sorting the keys (`jq -S`): they must be identical. Each backend also has its own tests of the document (`OpenApiIntegrationTest.java`, `framework/backend-node/test/openapi.it.ts`), and the Node tests check real results of the demo functions against the generated schemas.

## Not yet

- **Custom endpoints** (a project's own routes, like `/custom/project-stats` in the demo): not in the document. Later, a project could add its own OpenAPI file, merged into `/openapi.json`.

## Implementation order

1. **Fixed spec** *(built)*: `framework/spec/openapi.yaml`, and the Playwright API tests check responses against it (both backends).
2. **Function spec and Swagger UI** *(built)*: the SQL query, `GET /openapi.json` and `GET /docs` in dev mode, in both backends; the identical-document check in CI.
3. **TypeScript types** *(built)*: `nx run <project>:api-types`, the demo frontend and the client tests use the generated types, and the CI check that they are up to date.
