# The `unobase` command

> Status: built — creating a project (`create`, inside this repository), running it (`up`, `migrate`, `dev`, `api-types`, `down`, `db-reset`) and creating SQL files (`new …`). Next: publishing the packages, so a project can live in its own repository.

See also: [development-and-testing.md](development-and-testing.md) · [migrations.md](migrations.md) · [database-structure.md](database-structure.md)

## Decisions

- **One command for everything a project needs**, so Nx is optional: in this repository the demo's Nx targets just call it (`nx run demo:up` runs `unobase up`).
- **An npm package**, `@unobase/cli` (`framework/cli`), giving the `unobase` command. In this repository: `npx unobase …`.
- **It works on a project folder:** the one it is run in (or a folder inside it), or `--project <folder>` (`-C`). A project folder has `compose.yaml` and `db/`.
- **Settings come from the project's files**, never from the command's own config: `.env` (or `.env.example` when there is no `.env` yet) for ports and database accounts, and an optional `unobase.json` for what the commands can't guess.

## Creating a project

```bash
npx unobase create my-shop                  # Node backend
npx unobase create my-shop --backend java   # Java backend (--package com.example.shop for its Java package)
npm install                                 # Node: links the new backend to @unobase/server
cd projects/my-shop && npx unobase dev
```

It creates `projects/<name>`, **backend only**: the frontend is the developer's, calling the API with the [client](client.md).

| What | Contents |
|---|---|
| `db/` | The framework's SQL, copied from the demo (where CI tests it) and renumbered: callbacks, the auth, storage, realtime, jobs and email migrations (`V1`–`V8`) and their functions; a `realtime.authorize` that refuses every channel but the user's; empty `policies/` and `seeds/` folders. The project owns these files from then on |
| `backend-node/` or `backend/` | The backend: the Unobase server with the project's settings, ready for its own routes |
| `compose.yaml` | PostgreSQL, Flyway, RustFS, Mailpit, and the backend's image (the `full` profile) |
| `.env.example` and `.env` | The **next free port block** (the demo is number 1, 10100–10199; the next project gets 10200–10299), its own database accounts and bucket; `UB_APP_URL` and `UB_CORS_ORIGINS` point at the block's frontend port (`…00`) |
| `api/openapi.yaml` | Empty: the project's own endpoints go there ([openapi.md](openapi.md)) |
| `unobase.json`, `project.json`, `README.md` | The backend for `dev`, the Nx targets (`nx run my-shop:dev`, …), how to run and grow it |

The repository is changed so the backend builds: the Node backend joins the npm workspaces (`package.json`), the Java backend the Maven modules (`pom.xml`). The Java image builds its backend alone, not through those modules (only its own folder is in the image).

## Running a project

| Command | What it does |
|---|---|
| `unobase up` | Starts the development services (every service of `compose.yaml` without a profile: PostgreSQL, RustFS, Mailpit), then runs the migrations |
| `unobase up --full` | Everything in Docker, the backend and frontend too (the `full` profile), as in CI |
| `unobase migrate` | Applies `db/` to the database (Flyway, [migrations.md](migrations.md)); run it after changing a SQL file |
| `unobase dev [--backend node\|java]` | `up`, then the backend with dev mode on: Node restarts on code changes (`node --watch`), Java runs with Maven |
| `unobase api-types [--check]` | Writes the TypeScript types of the SQL functions and of the project's endpoints, from the local database ([openapi.md](openapi.md#typescript-types-for-the-client)); `--check` fails if the file is not up to date (CI) |
| `unobase down` | Stops everything; the data stays |
| `unobase db-reset` | Stops everything and **deletes the data** (the database and storage volumes) |

- `dev` gives the backend the project's `.env`, and environment variables win over it. Empty values are left out, so the backend's defaults apply.
- `dev` with the Java backend runs inside this repository for now (it uses `tools/mvnw.mjs`, after installing the framework's starter).

## Creating SQL files

Each command creates a file with the next number ([database-structure.md](database-structure.md), "Naming") and a starting content to fill in. Names are turned into snake_case (`"Add invoices"` → `add_invoices`).

| Command | File |
|---|---|
| `unobase new migration <name>` | `db/migrations/V<next>__<name>.sql` |
| `unobase new function <name>` | `db/functions/R__1_<next>_<name>.sql`, an exposed function to fill in |
| `unobase new policy <name>` | `db/policies/R__2_<next>_<name>.sql`, an example policy in comments |
| `unobase new seed <name> [--env …]` | `db/seeds/shared/R__3_<next>_<name>.sql`, or `db/seeds/<env>/R__4_…` with `--env local\|staging\|production` |

`<next>` is one more than the highest migration version, or the next multiple of 10 in the folder (`010`, `020`, …). A name already used in the folder is refused.

## `unobase.json`

Optional, next to `compose.yaml`. The demo's:

```json
{
  "backend": "node",
  "apiTypes": {
    "out": "frontend/src/app/api-types.ts",
    "name": "DemoFunctions",
    "endpoints": "DemoEndpoints"
  }
}
```

| Field | Used by |
|---|---|
| `backend` | `dev`: the backend to run, `node` (`backend-node/`) or `java` (`backend/`). Not needed when the project has only one |
| `apiTypes.out`, `apiTypes.name` | `api-types`: the file to write, and the name of the function map. Flags `--out` and `--name` win |
| `apiTypes.endpoints` | `api-types`: the name of the endpoint map, from `api/openapi.yaml` (flag `--endpoints`) |

## Later

- **Publishing** `@unobase/cli`, `@unobase/server` and the Spring starter, so a project can live in its own repository (`npx @unobase/cli create my-app`).
