# Backend

> Status: built. This page describes the Java backend; the [Node backend](backend-node.md) serves the same API.

See also: [architecture.md](architecture.md) · [database-structure.md](database-structure.md)

`backend` is the app every request goes through (see [Access rule](architecture.md#access-rule)). It is the only component that holds database credentials.

## Endpoints

`backend` serves two kinds of endpoints:

1. **Auto-exposed SQL functions (default).** Out of the box, `backend` exposes SQL functions from `db/functions/` as HTTP endpoints, with no code to write. Only functions in the **`public`** schema are exposed; every other schema is private (see [Postgres schemas](database-structure.md#postgres-schemas)).
2. **Custom endpoints (optional).** The developer can add their own endpoints in `backend` for anything a SQL function is not suited to (e.g. webhooks, emails, payments).

### Endpoints provided by the framework

| Endpoint | Purpose |
|---|---|
| `POST /rpc/<name>` | Call `public.<name>` — body: JSON object of named arguments, e.g. `{"project_name": "Website"}` |
| `/auth/*` | Signup, login, logout, current user (see [authentication.md](authentication.md)) |
| `/storage/files`, `/storage/public` | Private and public files (see [storage.md](storage.md)) |
| `GET /realtime/events`, `GET /realtime/socket` | Events over SSE, live channels over WebSocket (see [realtime.md](realtime.md)) |
| `GET /openapi.json`, `GET /docs` | The API spec and Swagger UI, in dev mode only (see [openapi.md](openapi.md)) |
| `/actuator/health` | Health check |

**`/rpc` rules:** SQL defaults apply to omitted arguments; unknown or missing arguments → `400`; unknown function → `404`. The result is serialized to JSON by PostgreSQL (a row → object, or `null` when there is none, `SETOF` → array, scalar → value, `void` → `204`). SQL errors map to HTTP: `42501` (insufficient privilege, e.g. `RAISE ... USING ERRCODE = '42501'`) → `403`; `RAISE EXCEPTION` → `400`; invalid input / constraint violations → `400`.

Not exposed (logged as a warning): overloaded function names, unnamed / `OUT` / `VARIADIC` arguments, functions returning `trigger` or other pseudo-types.

A function can move to code at any time: a route on the same `/rpc/<name>` path replaces it, and the frontend doesn't notice (see [Moving an RPC function to code](architecture.md#moving-an-rpc-function-to-code)).

Background jobs run inside the backend, on every instance (see [jobs.md](jobs.md)), and so do emails: SQL calls `ub_email.send()`, the backend sends over SMTP (see [email.md](email.md)).

**Custom endpoints** use the `UnobaseDb` helper: `db.asCurrentUser(jdbc -> ...)` runs as the current user (RLS applies); `db.asSystem(jdbc -> ...)` runs without a user, as an explicit opt-in. `CurrentUser.require()` gives the logged-in user (401 otherwise), `CurrentUser.requireRole("admin")` also checks an app role (403 otherwise, [roles](authentication.md#roles)). Throw `ApiException` (e.g. `new ApiException(HttpStatus.NOT_FOUND, "not_found", "No such project")`) for the usual `{"error", "message"}` answer. Example: `projects/demo/backend/.../ProjectStatsController.java`.

For beans or settings that differ by deployment, use the Spring profiles the starter activates from `UB_ENV` and `UB_DEV_MODE`: `@Profile("production")`, `application-staging.yml`, `@Profile("devMode")` (see [configuration.md](configuration.md#spring-profiles-java-backend)).

Describe each custom endpoint in the project spec, `projects/<project>/api/openapi.yaml` (property `unobase.api.location`, default `api`): it is merged into `/openapi.json`, checked at startup, and typed in the client. In dev mode, the backend warns about routes the spec doesn't describe, and operations it describes that no route answers. See [openapi.md](openapi.md#custom-endpoints-the-projects-own-spec).

## Technology

**Spring Boot 4 + Java 25**, built with **Maven**.

Why:

- **Flyway is a Java library:** the startup check uses Flyway's own read-only `validate`. Migrations themselves run before the app starts, never inside it (see [migrations.md](migrations.md)). The Flyway library version matches the `flyway/flyway` image.
- **Mature security** (Spring Security) for authentication.
- **Excellent real-database testing** (Testcontainers), matching [development-and-testing.md](development-and-testing.md).
- **Batteries included:** HTTP, database access, configuration, health checks.
- **Memory** (~200–300 MB on the JVM) fits easily on a small VPS. A GraalVM native image (~80 MB) is possible later as an optimization.

Custom endpoints written by the developer are therefore written in **Java**.

### Other languages

Java was the first implementation. The **Node backend** is the second, built for cheaper, simpler deployment ([backend-node.md](backend-node.md)): it implements the same **specification** and passes the same **HTTP test suite**, and the `db/` folder, the database and the frontend don't change. More languages could follow the same way. See [Multi-language backends](architecture.md#multi-language-backends).
