# Monobase

A framework to **build apps faster** and **share code between projects**: one backend app and one PostgreSQL database per project, with business logic in SQL functions exposed automatically as an API.

> Status: design phase (POC). "Monobase" is a working name.

## Docs

- [Architecture](docs/architecture.md) — vision, goals, workspace and project structure
- [Backend](docs/backend.md) — Spring Boot 4, Java 25, Maven; auto-exposed SQL functions + custom endpoints
- [Database structure](docs/database-structure.md) — Flyway folders, Postgres schemas, naming rules
- [Authentication](docs/authentication.md) — email + password, passing the user to PostgreSQL (RLS)
- [Storage](docs/storage.md) — private files, local disk or S3-compatible
- [Development & testing](docs/development-and-testing.md) — real components, Docker, test data
- [Configuration](docs/configuration.md) — ports and environment variables
- [Email](docs/email.md) — not in the POC
