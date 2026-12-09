# CLI

> Status: built — a project's `unobase/` folder (`init`, in your repository or inside this one), running its services (`up`, `migrate`, `admin`, `api-types`, `down`, `db-reset`), creating SQL files (`new …`), the Nx plugin (`@unobase/nx`, [Nx](#nx)) and Turborepo's tasks ([Turborepo](#turborepo)). Your backend and frontend are yours: the CLI generates neither (decided 2026-12-08). `@unobase/cli` and the backend packages are ready to publish to npm ([Publishing](#publishing));

See also: [development-and-testing.md](../contributing/development-and-testing.md) · [migrations.md](../database/migrations.md) · [database-structure.md](../database/database-structure.md)

## Decisions

- **One command for everything a project needs**, so Nx is optional: in this repository the Nx targets of a project's parts just call it (`nx run demo-unobase:up` runs `unobase up`).
- **An npm package**, `@unobase/cli` (`framework/packages/cli`), giving the `unobase` command. In this repository: `npx unobase …`.
- **It runs in the project's Unobase folder, the one with `unobase.yaml`, and nowhere else** (decided 2026-12-09): nothing is searched, not the folders above, not the folders below, and there is no `--project` flag: `cd` to the folder you mean. A project folder has its Unobase folder, like Supabase's `supabase/`: `unobase.yaml` (the project, the app's settings) and `unobase-local.yaml` (what differs on this machine), `db/` (the SQL), and the project's own services if it has some (`compose.yaml`). It is the folder you make and run `unobase init` in, `unobase/` by convention; any name works, as the folder with `unobase.yaml` is the one (one per project). The rest of the folder is the builder's: backends, frontends.
- **Settings come from the project's `unobase/` files**, never from the command's own config: its name and the app's settings (`unobase.yaml`), what an environment changes (`unobase-local.yaml`: its ports in `local`) ([configuration.md](configuration.md#the-projects-configuration-unobaseyaml)). The backend reads it itself; the command gives Docker Compose the local values, as variables.

## Starting a project

**`unobase init` fills your project's Unobase folder**, `unobase/`, which you make first in your repository (`mkdir unobase`, then `cd unobase`), as `supabase init` makes `supabase/` (decided 2026-12-08). Your backend and your frontend are yours, in your stack: the backend uses `@unobase/core` and the pieces it needs, through the adapter of its framework ([backend.md](backend.md)); the frontend calls the API with the [client](client.md). The CLI generates neither.

```bash
npm install -D @unobase/cli                 # in your repository
mkdir unobase                               # the Unobase folder, any name: init makes none
cd unobase
npx unobase init                            # here: its settings, free ports (or --base-port 10700), db/
npx unobase up                              # PostgreSQL, storage and Mailpit in Docker, then the migrations
```

Before starting your frontend, `npx unobase frontend-config` writes its `config.json`, in the folder `frontend.config-dir` names (uncomment it in `unobase.yaml`: `../frontend/public`) ([client.md](client.md#runtime-configuration-configjson)).

Then your backend, next to `unobase/` (e.g. `backend/src/main.ts`): `createBackend({ config: '<path to>/backend/config.yaml', pieces: [...] })` ([backend.md](backend.md#your-backend)). Before starting it, `npx unobase backend-config` writes that `config.yaml` (`--env <name>` for a deployment): the backend reads only it, never `unobase.yaml`. Then run it with `UB_DEV_MODE=true` on your machine (`node --watch src/main.ts`).

What `unobase/` gets:

| What | Contents |
|---|---|
| `unobase.yaml`, `unobase-local.yaml` | `unobase.yaml`: the project's name and the app's settings, every environment's, with the secrets a deployment provides as `${NAME}`, to fill in ([configuration.md](configuration.md#the-projects-configuration-unobaseyaml)). `unobase-local.yaml`: what differs on this machine, its **ports**, the first free ones (`--base-port <port>` to choose their block, e.g. 10700; edit them later, [configuration.md](configuration.md#ports)), its own database accounts and bucket, and `frontend.url` and `cors-origins` at the block's frontend port (`…00`) |
| `db/` | Only the project's SQL, empty to start: `migrations/` (its first migration is `V1`), `functions/`, `policies/` and `seeds/` (`shared/`, `local/`, `staging/`: seeds never run in production). The framework's SQL (auth, storage, realtime, jobs, email) is not copied: it comes with `@unobase/core` and is applied first ([migrations.md](../database/migrations.md#the-frameworks-sql)). Nor are its hooks, such as `protected.realtime_authorize` (who may join which realtime channel): you write one when you need it ([realtime.md](../features/realtime.md#channels)) |
| `.gitignore` | `data/`: what this machine writes there stays out of Git, the uploaded files (`data/storage`) and the `config.yaml` that `unobase admin` and `unobase api-types` write (`data/admin`, `data/api-types`) |

- **The folder is yours to make:** `unobase init` makes none; it writes `unobase.yaml`, `unobase-local.yaml`, `.gitignore` and `db/` in the folder it runs in, which must be empty (hidden files aside, such as `.gitkeep`). That folder is the Unobase folder, any name (`unobase/`, `database/`…), its parent the project folder: `npx unobase init` in `apps/shop/unobase/` (`mkdir -p apps/shop/unobase`, then `cd apps/shop/unobase`) makes the project `apps/shop`. Refused: `unobase init <folder>` (make the folder, then run it there), a folder with files, `node_modules` or a name starting with a dot, a project folder that has a `unobase.yaml` already in another folder (one per project). Your backend's `config:` is that folder's `unobase.yaml`.
- **The project's name:** `--name <name>`, else your `package.json`'s (without its scope), else the folder's; 2 to 32 lowercase letters, digits and dashes. It names the local database, accounts and bucket.
- **Nothing else of yours changes:** no `package.json`, workspaces or catalog written. A folder with a Unobase folder already is refused.
- **Inside this repository**, in `projects/<name>/unobase/`: its ports come after the other projects', and its editor schemas are the repository's.

**Package managers: npm, pnpm, Yarn and Bun.** The CLI reads yours from your repository (`packageManager` in `package.json`, else its lockfile) to spell the commands it prints and runs: `npx unobase`, `yarn exec unobase`, `bun x unobase`. **pnpm: `npx unobase` too**, in the Unobase folder: `pnpm exec` runs its command in the package's folder, not the one you typed it in (the CLI says so), while npx keeps the folder and finds the CLI pnpm installed. In npm workspaces, npx runs it in the package's folder too, but keeps the folder it was typed in (`INIT_CWD`), which the CLI uses. `unobase admin` runs an admin backend that isn't installed with `npx`, `pnpm dlx`, `yarn dlx` or `bun x`. Each one's commands come from [package-manager-detector](https://github.com/antfu-collective/package-manager-detector). **Bun is the package manager only:** Node runs the backend and the `unobase` command. **Yarn:** in `.yarnrc.yml`, `nodeLinker: node-modules` (Docker Compose mounts the framework's SQL from `node_modules/@unobase/core`), and `npmPreapprovedPackages: ['@unobase/*']`: Yarn holds back a version less than a day old (`npmMinimalAgeGate`), so a Unobase release installs the day it is out, the other libraries still wait.

Tested as builders get it by [unobase-tests](https://github.com/gridatek/unobase-tests): a repository of each package manager, a backend in each framework, as [backend.md](backend.md#your-backend) shows it.

**From 0.5:** `unobase create`, `unobase new backend` and `unobase dev` are gone; the commands say what to run instead. A backend they generated is yours already: nothing to change in it but its `dev` script (`unobase up`, then `node --watch src/main.ts` with `UB_DEV_MODE=true`).

## Running a project

| Command | What it does |
|---|---|
| `unobase up` | Starts the development services (every service without a profile: PostgreSQL, RustFS, Mailpit), then runs the migrations |
| `unobase migrate [--flyway]` | Applies the framework's SQL, then `unobase/db/`, to the database (Flyway, [migrations.md](../database/migrations.md)); run it after changing a SQL file. `--flyway`: with the Flyway command line on the `PATH` instead of Docker ([without Docker](../database/migrations.md#without-docker-unobase-migrate---flyway)) |
| `unobase admin` | `up`, then the framework's admin on the project's database, with dev mode on: the admin backend and the admin frontend, at the local `admin-backend.url` (`/admin/`) ([admin.md](../features/admin.md)). `@unobase/admin-backend`: the project's if installed, else the one of the CLI's version, through `npx` |
| `unobase api-types [--check]` | Writes the TypeScript types of the SQL functions, from the local database, and of your backend's endpoints, from its `openapi.yaml` (`--endpoints <Type> --spec <file>`) ([openapi.md](../database/openapi.md#typescript-types-for-the-client)); `--check` fails if the file is not up to date (CI) |
| `unobase config [--env <name>] [--format text\|json]` | Shows an environment's settings as the backend reads them (`local` by default), and the variables its deployment provides; refuses when something it requires is missing ([configuration.md](configuration.md#who-reads-it)) |
| `unobase backend-config [--env <name>] [--admin]` | Writes the backend's `config.yaml` in the environment's `backend.config-dir`, from the Unobase folder (default `local`): its settings as `unobase.yaml` and the environment's file write them, `${…}` kept (the backend fills them in at startup: no secret in the file), this machine's services left out. The backend reads it with `createBackend({ config: '…/config.yaml' })`, and nothing else: run it before starting the backend, and again after changing `unobase.yaml` ([backend.md](backend.md#its-settings-configyaml)); start it with `UB_ENV` and `UB_DEV_MODE` as always. As for the frontend, give production its own `config-dir` (`unobase-production.yaml`), so `--env production` doesn't overwrite the local file. `--admin`: the admin backend's, at `admin-backend`'s address, in `admin-backend.config-dir`, else `data/admin/` ([admin.md](../features/admin.md)) |
| `unobase frontend-config [--env <name>] [--admin]` | Writes the frontend's `config.json` ([client.md](client.md#runtime-configuration-configjson)) in the environment's `frontend.config-dir`, from the Unobase folder (default `local`): `backendUrl` from `backend.url`, `storageUrl` from `storage.public-url`, `authClientId` from `frontend.auth-client-id` (external mode, a frontend with its own client at the login server; empty: the backend's, from `GET /auth/config`); `devMode` from `UB_DEV_MODE` (where it runs), never a secret. Another environment's `${…}` come from the variables: only these values'. `config-dir` in `unobase.yaml` is every environment's: give production its own in `unobase-production.yaml` (e.g. `config-dir: ../frontend/dist/browser`, the build), so `--env production` doesn't overwrite the local `config.json`. `--admin`: the admin page's, when hosted on its own, in `admin-frontend.config-dir` ([admin.md](../features/admin.md)) |
| `unobase down` | Stops everything; the data stays |
| `unobase db-reset` | Stops everything and **deletes the data** (the database and storage volumes) |
| `unobase compose <arguments>` | Any Docker Compose command on the project's services: `unobase compose logs postgres`, `unobase compose ps`, `unobase compose --profile keycloak up -d` |

- **The services are the framework's:** `compose.yaml` comes with `@unobase/cli` and is updated with it, never copied into a project ([Docker](../contributing/development-and-testing.md#docker)). The commands run it with the project's name, its `unobase/` folder, its local settings and its SQL; the project's own `unobase/compose.yaml` (and `compose.override.yaml`), when there, on top. Only services: never the project's backends and frontends, which run on their own.
- **Your backend runs on its own**, in dev mode on your machine (`UB_DEV_MODE=true`): it reads the project's settings itself, its `local` environment ([configuration.md](configuration.md#who-reads-it)). `admin` runs the admin backend the same way, the project's `unobase.yaml` as its argument.

## Nx

**`@unobase/nx`, an Nx plugin:** each project's Unobase folder, the folder with `unobase.yaml`, is an Nx project, `<project>-unobase`, whose targets are the `unobase` commands (inferred tasks: no `project.json` to write or keep up to date; a new version of the plugin changes them all).

```bash
npx nx add @unobase/nx                      # installs it, registers it in nx.json, adds @unobase/cli if missing
npx nx g @unobase/nx:project apps/shop/unobase   # from the root: apps/shop/unobase/ (unobase init), the Nx project shop-unobase
npx nx run shop-unobase:up
```

**`nx g @unobase/nx:project [<folder>]`** makes the Unobase folder (`unobase/` by default), then runs `unobase init` in it: the same files and messages, written by the `unobase` command, with its options (`--name`, `--base-port`). Its last part is the Unobase folder's name, its parent the project folder (made if missing).

It reads the path as Nx's own generators do (`@nx/js:library`, `@nx/angular:library`…): from the folder you're in, **unless the path starts with that folder** (counted from the workspace root): then from the root. So in `apps/`:

| You type | It makes |
|---|---|
| nothing | `apps/unobase/` |
| `shop/unobase` | `apps/shop/unobase/` |
| `apps/shop/unobase` | `apps/shop/unobase/` (starts with `apps/`: from the root) |

From the workspace root, `apps/shop/unobase` is `apps/shop/unobase/`.

A project has one Unobase folder: one with a `unobase.yaml` already, whatever its name, is refused. The generator registers the plugin and adds `@unobase/cli` first when they are missing, so it works without `nx add`. Without the generator, `npx unobase init` in a folder you make, `apps/shop/unobase/`, gives the same.

| Target | Runs, in the Unobase folder (its Nx project's root) |
|---|---|
| `up`, `down`, `migrate`, `db-reset` | `unobase up`, `down`, `migrate`, `db-reset` |
| `admin` | `unobase admin` (continuous) |
| `config` | `unobase config` |
| `api-types`, `api-types-check` | `unobase api-types`, `--check`: only when `unobase.yaml` has `api-types` with `out` and `name` |
| `frontend-config` | `unobase frontend-config`: only when `unobase.yaml` has `frontend.config-dir`. A frontend's `serve` and `build` can run it first: `"dependsOn": [{ "projects": ["shop-unobase"], "target": "frontend-config" }]` (this repository's example projects do) |

- **Its name and tags:** `<project>-unobase` (`unobase.yaml`'s `project`), tagged `project:<project>` and `type:unobase`. Nothing is cached: each target acts on the database or Docker.
- **Target names** are the plugin's options in `nx.json`: `{ "plugin": "@unobase/nx", "options": { "upTargetName": "db-up" } }` (`upTargetName`, `downTargetName`, `migrateTargetName`, `dbResetTargetName`, `adminTargetName`, `configTargetName`, `apiTypesTargetName`, `apiTypesCheckTargetName`).
- **Your backend depends on it**, so that `nx affected` sees a change to the SQL or the settings: `"implicitDependencies": ["shop-unobase"]` in the backend's `project.json` (or `nx.implicitDependencies` in its `package.json`). Its dev target can start the services first: `"dependsOn": ["shop-unobase:up"]`.
- **`unobase init` doesn't touch `nx.json`:** in an Nx workspace without the plugin, it prints `nx add @unobase/nx`.
- **Ports:** each project of the workspace gets its own block: `unobase init` skips the ports of every other Unobase folder in the monorepo ([configuration.md](configuration.md#ports)).
- **Nx 24.1 and later** (the version tested); `@nx/devkit` and `yaml` are its peer dependencies. This repository uses it for its examples (`demo-unobase`…).

## Turborepo

**No plugin:** Turborepo's tasks are your packages' scripts. Add the `unobase` commands to the project's `package.json` (the folder with `unobase/`), each run in `unobase/`, and their tasks to `turbo.json`, never cached (each one acts on the database or Docker), `admin` persistent (it keeps running):

```jsonc
// apps/my-app/package.json
"scripts": {
  "unobase:up": "cd unobase && unobase up",
  "unobase:down": "cd unobase && unobase down",
  "unobase:migrate": "cd unobase && unobase migrate",
  "unobase:db-reset": "cd unobase && unobase db-reset",
  "unobase:admin": "cd unobase && unobase admin",
  "unobase:config": "cd unobase && unobase config"
}
```

```jsonc
// turbo.json
"tasks": {
  "unobase:up": { "cache": false },
  "unobase:down": { "cache": false },
  "unobase:migrate": { "cache": false },
  "unobase:db-reset": { "cache": false },
  "unobase:admin": { "cache": false, "persistent": true },
  "unobase:config": { "cache": false }
}
```

```bash
mkdir -p apps/my-app/unobase
cd apps/my-app/unobase
npx unobase init                            # (@unobase/cli installed at the root)
cd ../../..
npx turbo run unobase:up --filter=my-app    # from the root
```

- **Your backend's dev task can start the services first:** `"dev": { "dependsOn": ["unobase:up"], "cache": false, "persistent": true }` in `turbo.json` runs the package's own `unobase:up` before its `dev`; a backend in another package names the project's: `"dependsOn": ["my-app#unobase:up"]`.
- **Ports:** each project of the workspace gets its own block ([Nx](#nx), "Ports": the same for any monorepo).
- Tested with Turborepo 2 (create-turbo, npm): unobase-tests' testcase8.

## Creating SQL files

Each command creates a file with the next number ([database-structure.md](../database/database-structure.md), "Naming") and what to start from. A migration holds only SQL, no comments: it runs once, and correcting a comment later would change its checksum, which every database that ran it refuses. Repeatable files (functions, policies, seeds) run again when they change, so their comments can be corrected freely. Names are turned into snake_case (`"Add invoices"` → `add_invoices`).

| Command | File |
|---|---|
| `unobase new migration <name>` | `unobase/db/migrations/V<next>__<name>.sql` (empty): runs once, never edited once applied ([migrations.md](../database/migrations.md)) |
| `unobase new function <name>` | `unobase/db/functions/R__1_<next>_<name>.sql`, an exposed function to fill in |
| `unobase new policy <name>` | `unobase/db/policies/R__2_<next>_<name>.sql`, an example policy in comments |
| `unobase new seed <name> [--env …]` | `unobase/db/seeds/shared/R__3_<next>_<name>.sql`, or `unobase/db/seeds/<env>/R__4_…` with `--env local\|staging`, or the project's own environment (its folder is made, and `environments.<env>` added to `unobase.yaml`). Never `--env production`: seeds don't run there ([database-structure.md](../database/database-structure.md#seeds--development-and-test-data-repeatable-never-in-production)) |

`<next>` is one more than the highest migration version, or the next multiple of 10 in the folder (`010`, `020`, …). A name already used in the folder is refused.

## The commands' own settings

In `unobase.yaml` too, so that they run without flags ([configuration.md](configuration.md#the-projects-configuration-unobaseyaml)). With Nx, a target's flags do the same (the examples' frontends: `unobase api-types --out ../frontend/src/app/api-types.ts --name DemoFunctions`).

```yaml
api-types:
  out: ../frontend/src/app/api-types.ts
  name: AppFunctions
  endpoints: AppEndpoints
  spec: ../backend/openapi.yaml
```

| Key | Used by |
|---|---|
| `api-types.out`, `api-types.name` | `api-types`: the file to write, and the name of the function map. Flags `--out` and `--name` win |
| `api-types.endpoints`, `api-types.spec` | `api-types`: the name of the endpoint map, and the spec it comes from, your backend's `openapi.yaml` (flags `--endpoints`, `--spec`) |

Their paths are from the Unobase folder, where the command runs and `unobase.yaml` is (`../frontend/…` for the project's `frontend/`), the flags' too.

## From an older version

The commands say what to move when they find a project made by an older version.

- **From 0.9:** `app-url` is `frontend.url` now (`frontend:` with `url:` under it), and `backend-url` is `backend.url`, in `unobase.yaml` and each `unobase-<env>.yaml`; the backend says so if one is left. Next to each, `config-dir` says where `unobase frontend-config` writes the frontend's `config.json`, and `unobase backend-config` the backend's `config.yaml`.
- **From 0.9:** the backend reads only its `config.yaml`, never `unobase.yaml`: set `backend.config-dir` (e.g. `../backend`), run `npx unobase backend-config` before starting it (`--env <name>` in the deploy workflow), and change `createBackend({ config })` to the file it writes. Pointed at `unobase.yaml`, the backend stops and says so. It no longer checks the database against `db/` at startup: `unobase migrate` keeps it current.
- **From 0.9:** a setting is its key everywhere, never a `UB_` name: `createBackend`'s `settings` and `defaults` take `{ 'backend.port': '0' }`, not `{ UB_SERVER_PORT: '0' }`, and `defaults: { 'openapi.file': … }` for your spec. An old name is refused, with its key. Only `UB_ENV` and `UB_DEV_MODE` stay variables.
- **From 0.9:** Mailpit's SMTP port is `services.mailpit-smtp`, under `services:` in `unobase-local.yaml` (`unobase up` refuses to start without it): add it with your `email.smtp.port`'s value. `email.smtp.port` is only where the backend sends, a real server's if you like.
- **From 0.9:** `unobase init` writes `unobase/.gitignore` with `data/` (uploaded files, the `config.yaml` that `unobase admin` and `unobase api-types` write): in a Unobase folder made before, add it by hand.
- **From 0.9:** `server.port` is `backend.port` now (`port:` under `backend:`, next to `url:`; the `server:` section is gone), in `unobase.yaml` and each `unobase-<env>.yaml`; a file or code that still has it is refused with where it went. `unobase init` writes `${PORT:3000}`: the platform's `PORT`, else 3000, the usual default of JavaScript backends (8080 before).
- **From 0.9:** `services.admin` is `admin-backend.port` now, with `admin-backend.url`: the admin apart from the backend has a section of its own, as the backend, in any environment (`unobase backend-config --admin` writes its `config.yaml`). In `unobase-local.yaml`: `admin-backend:` with `url: http://localhost:<port>` and `port:`. A file that still has it is refused with where it went ([admin.md](../features/admin.md)).
- **From 0.8:** the commands run in the Unobase folder only (`cd unobase`), and `--project` (`-C`) is gone; `unobase init` makes no folder (`mkdir unobase`, `cd unobase`, then `unobase init`). Your scripts that run `unobase` from the project folder `cd` into the Unobase folder first, as [Turborepo](#turborepo)'s do. `api-types`' paths, its flags' and `unobase.yaml`'s, are from `unobase/` now: `../frontend/…`. The Nx targets run in the Unobase folder by themselves.

- **Made by 0.5** (`infra/` and `db/` side by side): move `db/` into `unobase/`.
- **Made before 0.5** (`compose.yaml` and `.env` in the project's folder): move `db/` into `unobase/`.
- **Then the settings** (`.env.example`, `.env`, `unobase.json`): into `unobase/unobase.yaml` and `unobase-local.yaml` (`unobase init` in an empty folder writes them to start from): each environment's settings under its keys, secrets as `${NAME}` ([configuration.md](configuration.md#the-projects-configuration-unobaseyaml)). Then delete the old `.env`: nothing reads it.
- **Then `compose.yaml`:** its services are the framework's now ([Running a project](#running-a-project)). Delete it, or keep in `unobase/compose.yaml` only the services you added (a frontend…), without `name:`; their paths are from `unobase/`.
- **Inside this repository**, the Nx projects `<project>-db` and `<project>-infra` are one now, `<project>-unobase` (inferred by `@unobase/nx`, [Nx](#nx)), and a backend's `serve` is `node --watch src/main.ts`: its `src/main.ts` names the project's `unobase.yaml` (`config:`).

## Publishing

Every package of Unobase is **released together, with one version**: the client (`@unobase/client`), the backend packages (`@unobase/core`, the pieces and the framework adapters), the admin (`@unobase/admin-backend`), `@unobase/cli` and `@unobase/nx` (each depends on `^` that version of the others). The libraries they use are peer dependencies, whose versions the backend chooses ([backend.md](backend.md#versions)). In this repository their `package.json` files point at the TypeScript sources, which Node runs here but not from `node_modules`; `tools/stage-packages.ts` builds what is published, in `dist-packages/`, each package after the ones it depends on (their types come from their `dist/`):

| Package | Contents |
|---|---|
| `@unobase/client` | Its own `package.json`, as it is: the compiled JavaScript and types (`tsconfig.lib.json`), and its sources ([client.md](client.md)) |
| `@unobase/core` | The compiled JavaScript and types (`tsconfig.build.json`), and the framework's SQL (its `sql/` folder, as in this repository: a project's migrate step reads it from `node_modules/@unobase/core/sql`) |
| `@unobase/auth`, `rpc`, `storage`, `realtime`, `jobs`, `email` | The compiled JavaScript and types |
| `@unobase/admin` | The same, and the admin frontend's build (`nx build admin-frontend`, in `app/`), which the piece serves at `/admin/` |
| `@unobase/hono`, `express`, `fastify` | The compiled JavaScript and types; their framework is a peer dependency |
| `@unobase/openapi` | The same, and the framework's spec (its `spec/` folder, as in this repository) |
| `@unobase/admin-backend` | The admin backend (`framework/apps/admin-backend`), compiled: the `unobase-admin-backend` command, which `unobase admin` runs. An app: its libraries are dependencies, at the versions tested here |
| `@unobase/cli` | The compiled JavaScript (the `unobase` command) and the services of every project (its `compose/compose.yaml`); it depends on `core` (the SQL) and `openapi` (`api-types`) |
| `@unobase/nx` | The Nx plugin ([Nx](#nx)), compiled, and its generators, `init` and `project` (`generators.json`, pointing at `dist/`); `nx`, `@nx/devkit` and `yaml` are peer dependencies |

```bash
node tools/stage-packages.ts --pack    # dist-packages/<package> and their .tgz files
```

- **Tested before every release:** CI's standalone-project job publishes the staged packages to a local registry (Verdaccio), makes a builder's repository outside this one (the packages from the registry, `unobase init`, a Hono backend as [backend.md](backend.md#your-backend) shows it), starts its services and its backend, and uses it.
- **Released framework migrations stay as they are, from 1.0 on:** CI fails when a file of `framework/packages/core/sql/migrations` in the last release tag was changed since (`tools/check-framework-migrations.ts`); a change is then a new migration. Before 1.0 they are edited in place ([migrations.md](../database/migrations.md#the-frameworks-sql)).
- **Releasing:** set the version in every package's `package.json` (`framework/packages/<package>`, the client included, and `framework/apps/admin-backend`: `tools/stage-packages.ts` refuses different ones), then push the tag `v<version>`: `.github/workflows/publish-packages.yml` checks, builds, smoke-tests and publishes them, with provenance. Or run it by hand (Actions → Publish the packages → Run workflow), on `main`'s versions: a version already on npm is skipped, so it publishes only what is missing.
- **Done when every package installs:** after publishing, the workflow waits up to 15 minutes until each `@unobase/<package>@<version>` can be downloaded from npm and its npm tag (`latest`, `test`) is on that version (`tools/wait-for-npm.ts`), and fails naming the ones that aren't, with npm's answer. npm can accept a package and serve it only minutes later: 0.9.0's `@unobase/fastify` answered 404 for a while after a successful publish, its `latest` still on 0.8.0. Then check later (`npm view`, `npm dist-tag ls`): a rerun publishes only a package npm never accepted, as it refuses to publish over a version it did.
- **Test versions:** to try a change as builders get it before releasing it, publish every package at a prerelease version from its branch, with no commit: `gh workflow run publish-packages.yml --ref <branch> -f version=0.4.0-test.1` (then `test.2`, `test.3`…; a version is published once). It goes under the npm tag `test`, never `latest`: `npm install @unobase/cli` doesn't get it, `@unobase/cli@test` does. The [unobase-tests](https://github.com/gridatek/unobase-tests) run it by hand with the version `test`. From a branch, the release refuses to run without a test version.
- **Authentication:** the `NPM_TOKEN` secret of the repository, an npm access token (granular, read and write on the `@unobase` scope, allowed to publish without two-factor), with provenance (the packages say which workflow run built them). Set it with `gh secret set NPM_TOKEN`; renew it before it expires. A version already on npm is skipped: a release that failed half way runs again.

## Later

