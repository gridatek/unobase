# Backend

> Status: draft.

See also: [architecture.md](architecture.md) · [database-structure.md](database-structure.md)

`backend` is the app every request goes through (see [Access rule](architecture.md#access-rule)). It is the only component that holds database credentials.

## Endpoints

`backend` serves two kinds of endpoints:

1. **Auto-exposed SQL functions (default).** Out of the box, `backend` exposes SQL functions from `db/functions/` as HTTP endpoints, with no code to write. Only functions in the **`public`** schema are exposed; every other schema is private (see [Postgres schemas](database-structure.md#postgres-schemas)).
2. **Custom endpoints (optional).** The developer can add their own endpoints in `backend` for anything a SQL function is not suited to (e.g. webhooks, emails, payments).

## Technology

**Spring Boot 4 + Java 25**, built with **Maven**.

Why:

- **Flyway is built in:** migrations run automatically when `backend` starts — central to the [database design](database-structure.md).
- **Mature security** (Spring Security) for authentication.
- **Excellent real-database testing** (Testcontainers), matching [development-and-testing.md](development-and-testing.md).
- **Batteries included:** HTTP, database access, configuration, health checks.
- **Memory** (~200–300 MB on the JVM) fits easily on a small VPS. A GraalVM native image (~80 MB) is possible later as an optimization.

Custom endpoints written by the developer are therefore written in **Java**.

### Other languages (future)

Java is the **first** implementation, not the only one. Other `backend` languages (TypeScript/Node first) can be added later by implementing the same **specification** and passing the same **HTTP test suite**. The `db/` folder, the database and the frontend do not change. See [Multi-language backends](architecture.md#multi-language-backends-future).
