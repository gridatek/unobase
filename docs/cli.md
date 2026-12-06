# The `unobase` command

> Status: built — creating a project (`create`: in its own repository, or inside this one), running it (`up`, `migrate`, `dev`, `api-types`, `down`, `db-reset`) and creating SQL files (`new …`). `@unobase/cli` and `@unobase/server` are ready to publish to npm ([Publishing](#publishing)); not yet: the Spring starter on Maven Central, so a project in its own repository has a Node backend for now.

See also: [development-and-testing.md](development-and-testing.md) · [migrations.md](migrations.md) · [database-structure.md](database-structure.md)

## Decisions

- **One command for everything a project needs**, so Nx is optional: in this repository the demo's Nx targets just call it (`nx run demo:up` runs `unobase up`).
- **An npm package**, `@unobase/cli` (`framework/cli`), giving the `unobase` command. In this repository: `npx unobase …`.
- **It works on a project folder:** the one it is run in (or a folder inside it), or `--project <folder>` (`-C`). A project folder has `compose.yaml` and `db/`.
- **Settings come from the project's files**, never from the command's own config: `.env` (or `.env.example` when there is no `.env` yet) for ports and database accounts, and an optional `unobase.json` for what the commands can't guess.

## Creating a project

**Backend only**: the frontend is the developer's, calling the API with the [client](client.md). Where it runs decides the layout.

**In its own repository** (anywhere but this repository):

```bash
npx @unobase/cli create my-app
cd my-app
npm install                                 # @unobase/server and the unobase command, from npm
npx unobase dev
```

`my-app/` gets a `package.json` (the backend is an npm workspace, `@unobase/cli` a dev dependency), a `.gitignore`, and a Dockerfile built from the project folder. It uses port block 1 (10100–10199): nothing tells which blocks other projects use, and `.env` changes them. Node backend only, until the Spring starter is on Maven Central.

**Inside this repository** (`projects/<name>`):

```bash
npx unobase create my-shop                  # Node backend
npx unobase create my-shop --backend java   # Java backend (--package com.example.shop for its Java package)
npm install                                 # Node: links the new backend to @unobase/server
cd projects/my-shop && npx unobase dev
```

What a project gets:

| What | Contents |
|---|---|
| `db/` | Only the project's SQL: an empty `migrations/` (its first migration is `V1`), a `private.realtime_authorize` hook that refuses every channel but the user's, empty `policies/` and `seeds/` folders. The framework's SQL (auth, storage, realtime, jobs, email) is not copied: it comes with the framework and is applied first ([migrations.md](migrations.md#the-frameworks-sql)) |
| `backend-node/` or `backend/` | The backend: the Unobase server with the project's settings, ready for its own routes |
| `compose.yaml` | PostgreSQL, Flyway (the framework's SQL, then `db/`), RustFS, Mailpit, and the backend's image (the `full` profile) |
| `.env.example` and `.env` | The **next free port block** (the demo is number 1, 10100–10199; the next project gets 10200–10299), its own database accounts and bucket; `UB_APP_URL` and `UB_CORS_ORIGINS` point at the block's frontend port (`…00`) |
| `api/openapi.yaml` | Empty: the project's own endpoints go there ([openapi.md](openapi.md)) |
| `unobase.json`, `README.md` | The backend for `dev`; how to run and grow it |
| `project.json` | Inside this repository: the Nx targets (`nx run my-shop:dev`, …) |

Inside this repository, the repository is changed so the backend builds: the Node backend joins the npm workspaces (`package.json`), the Java backend the Maven modules (`pom.xml`). The Java image builds its backend alone, not through those modules (only its own folder is in the image).

## Running a project

| Command | What it does |
|---|---|
| `unobase up` | Starts the development services (every service of `compose.yaml` without a profile: PostgreSQL, RustFS, Mailpit), then runs the migrations |
| `unobase up --full` | Everything in Docker, the backend and frontend too (the `full` profile), as in CI |
| `unobase migrate` | Applies the framework's SQL, then `db/`, to the database (Flyway, [migrations.md](migrations.md)); run it after changing a SQL file |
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

## Publishing

`@unobase/server` and `@unobase/cli` are **released together, with one version** (the CLI depends on exactly the server released with it, and its templates on `^` that version). In this repository their `package.json` files point at the TypeScript sources, which Node runs here but not from `node_modules`; `tools/stage-packages.ts` builds what is published, in `dist-packages/`:

| Package | Contents |
|---|---|
| `@unobase/server` | The compiled JavaScript and types (`tsconfig.build.json`), the framework's spec (`framework/spec`, in `spec/`) and SQL (`framework/sql`, in `sql/`: a project's migrate step reads it from `node_modules/@unobase/server/sql`) |
| `@unobase/cli` | The compiled JavaScript (the `unobase` command) |

```bash
node tools/stage-packages.ts --pack    # dist-packages/server, dist-packages/cli and their .tgz files
```

- **Tested before every release:** CI's standalone-project job publishes the staged packages to a local registry (Verdaccio), creates a project with `npx @unobase/cli create` outside the repository, builds its image, starts it in Docker and uses it.
- **Released framework migrations stay as they are:** CI fails when a file of `framework/sql/migrations` in the last release tag was changed since (`tools/check-framework-migrations.ts`); a change is a new migration.
- **Releasing:** set the version in `framework/backend-node/package.json` and `framework/cli/package.json`, then push the tag `v<version>`: `.github/workflows/publish-packages.yml` checks, builds, smoke-tests and publishes both, with provenance.
- **Authentication:** npm trusted publishing (OIDC), as for the [client](client.md#publishing-to-npm): no token in GitHub. npm only offers it on a package that exists, so the **first version** of each is published from a developer's machine with a temporary token, then trusted publishing is turned on for the workflow `publish-packages.yml` in each package's settings on npmjs.com:

```bash
node tools/stage-packages.ts
npm publish --access public ./dist-packages/server    # first: the CLI depends on it
npm publish --access public ./dist-packages/cli
```

## Later

- **The Spring starter on Maven Central** (`dev.unobase:unobase-spring-boot-starter`), so a project in its own repository can have the Java backend. Needs a Sonatype Central account, the `dev.unobase` namespace (verified through unobase.dev) and a GPG key.
