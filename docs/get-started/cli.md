# CLI

> Status: built and published on npm — a project's `unobase/` folder (`init`, in your repository or inside this one), running its services (`up`, `migrate`, `types`, `down`, `db-reset`), writing the apps' settings (`backend-config`, `frontend-config`), creating SQL files (`new …`), the Nx plugin (`@unobase/nx`, [Nx](#nx)) and Turborepo's tasks ([Turborepo](#turborepo)). Your backend and frontend are yours: the CLI generates neither ([Publishing](#publishing)).

See also: [development-and-testing.md](../contributing/development-and-testing.md) · [migrations.md](../database/migrations.md) · [database-structure.md](../database/database-structure.md)

## Decisions

- **One command for everything a project needs**, so Nx is optional: in this repository the Nx targets of a project's parts just call it (`nx run demo-unobase:up` runs `unobase up`).
- **An npm package**, `@unobase/cli` (`framework/packages/cli`), giving the `unobase` command. In this repository: `npx unobase …`.
- **It runs in the project's Unobase folder, the one with `unobase.yaml`, and nowhere else:** nothing is searched, not the folders above, not the folders below, and there is no `--project` flag: `cd` to the folder you mean. A project folder has its Unobase folder: `unobase.yaml` (the project, the app's settings) and `unobase-local.yaml` (what differs on this machine), `db/` (the SQL), and the project's own services if it has some (`compose.yaml`). It is the folder you make and run `unobase init` in, `unobase/` by convention; any name works, as the folder with `unobase.yaml` is the one (one per project). The rest of the folder is the builder's: backends, frontends.
- **Settings come from the project's `unobase/` files**, never from the command's own config: its name and the app's settings (`unobase.yaml`), what an environment changes (`unobase-local.yaml`: its ports in `local`) ([configuration.md](configuration.md#the-projects-configuration-unobaseyaml)). The apps never read these files: `backend-config` and `frontend-config` write each one its own file from them, and the command gives Docker Compose the local values, as variables.

## Starting a project

**`unobase init` fills your project's Unobase folder**, `unobase/`, which you make first in your repository (`mkdir unobase`, then `cd unobase`). Your backend and your frontend are yours, in your stack: the backend uses `@unobase/core` and the features it needs, through the adapter of its framework ([backend.md](backend.md)); the frontend calls the API with the [client](client.md). The CLI generates neither.

```bash
npm install -D @unobase/cli                 # in your repository
mkdir unobase                               # the Unobase folder, any name: init makes none
cd unobase
npx unobase init                            # here: its settings, free ports (or --base-port 10700), db/
npx unobase up                              # PostgreSQL, storage and Mailpit in Docker, then the migrations
```

`unobase.yaml` has one [app](configuration.md#the-apps), one server for the pages and the API. [Frontend and backend apart](frontend-and-backend-apart.md): write two in its place. Before starting a frontend of its own, `npx unobase frontend-config` writes its `config.json` in its `config-dir` ([client.md](client.md#runtime-configuration-configjson)).

Then your backend, next to `unobase/`: `mountUnobase(app, { features: [...] })` ([backend.md](backend.md#your-backend)). Before starting it, `npx unobase backend-config` writes its `config.yaml` in its `config-dir`, where `mountUnobase` looks (`--env <name>`: a deployment's settings): the backend reads only it, never `unobase.yaml`. Then run it with `UB_DEV_MODE=true` on your machine ([backend.md](backend.md#your-backend)).

What `unobase/` gets:

| What | Contents |
|---|---|
| `unobase.yaml`, `unobase-local.yaml` | `unobase.yaml`: the project's name and the app's settings, every environment's, with the secrets a deployment provides as `${NAME}`, to fill in ([configuration.md](configuration.md#the-projects-configuration-unobaseyaml)). `unobase-local.yaml`: what differs on this machine, its **ports**, the first free ones (`--base-port <port>` to choose their block, e.g. 10700; edit them later, [configuration.md](configuration.md#ports)), its own database accounts and bucket, the app at the block's first port (`…00`) |
| `db/` | Only the project's SQL, empty to start: `migrations/` (its first migration is `V1`; tables come with their RLS policies there), `functions/` and `seeds/` (`shared/`, `local/`, `staging/`: seeds never run in production). The framework's SQL (auth, storage, realtime, jobs, email) is not copied: it comes with `@unobase/core` and is applied first ([migrations.md](../database/migrations.md#the-frameworks-sql)). Nor are its hooks, such as `ub.auth_email` (the text of the login emails): you write one when you need it ([authentication.md](../auth/authentication.md#email-texts)) |
| `.gitignore` | `data/`: what this machine writes there stays out of Git, the uploaded files (`data/storage`) |

- **The folder is yours to make:** `unobase init` makes none; it writes `unobase.yaml`, `unobase-local.yaml`, `.gitignore` and `db/` in the folder it runs in, which must be empty (hidden files aside, such as `.gitkeep`; a `.gitignore` keeps its lines). That folder is the Unobase folder, any name (`unobase/`, `database/`…), its parent the project folder: `npx unobase init` in `apps/shop/unobase/` (`mkdir -p apps/shop/unobase`, then `cd apps/shop/unobase`) makes the project `apps/shop`. Refused: `unobase init <folder>` (make the folder, then run it there), a folder with files, `node_modules` or a name starting with a dot, a project folder that has a `unobase.yaml` already in another folder (one per project); and a folder not called `unobase` whose parent has no `package.json` and is in no Git repository: a new project's own folder, still empty, where you make `unobase/` first. Your backend reads the `config.yaml` that `unobase backend-config` writes from it.
- **The project's name:** `--name <name>`, else your `package.json`'s (without its scope), else the folder's; 2 to 32 lowercase letters, digits and dashes. It names the local database, accounts and bucket.
- **Nothing else of yours changes:** no `package.json`, workspaces or catalog written. A folder with a Unobase folder already is refused.
- **Inside this repository**, in `projects/<name>/unobase/`: its ports come after the other projects', and its editor schemas are the repository's.

**Package managers: npm, pnpm, Yarn and Bun.** The CLI reads yours from your repository (`packageManager` in `package.json`, else its lockfile) to spell the commands it prints and runs: `npx unobase`, `yarn exec unobase`, `bun x unobase`. **pnpm: `npx unobase` too**, in the Unobase folder: `pnpm exec` runs its command in the package's folder, not the one you typed it in (the CLI says so), while npx keeps the folder and finds the CLI pnpm installed. In npm workspaces, npx runs it in the package's folder too, but keeps the folder it was typed in (`INIT_CWD`), which the CLI uses. Each one's commands come from [package-manager-detector](https://github.com/antfu-collective/package-manager-detector). **Bun is the package manager only:** Node runs the backend and the `unobase` command. **Yarn:** in `.yarnrc.yml`, `nodeLinker: node-modules` (Docker Compose mounts the framework's SQL from `node_modules/@unobase/core`), and `npmPreapprovedPackages: ['@unobase/*']`: Yarn holds back a version less than a day old (`npmMinimalAgeGate`), so a Unobase release installs the day it is out, the other libraries still wait.

Tested as builders get it by [unobase-tests](https://github.com/gridatek/unobase-tests): a repository of each package manager, a backend in each framework, as [backend.md](backend.md#your-backend) shows it.

## Running a project

| Command | What it does |
|---|---|
| `unobase up` | Starts the development services (every service without a profile: PostgreSQL, RustFS, Mailpit), then migrates their database (your `db/` may still be empty), and ends with where each one is. Always on this machine, whatever `UB_ENV` says |
| `unobase migrate` | Applies the framework's SQL, then `unobase/db/`, to the database, at the database of the environment `UB_ENV` names, with Flyway as `migrate.runner` says: `download` (its command line, downloaded once for this machine) or `docker` (its image: Linux on arm64, which has no download) ([migrations.md](../database/migrations.md#two-runners-migraterunner)); run it after changing a SQL file. Before anything, it connects, and says in a line what is wrong with the address, the account or the certificate; it warns when the server isn't the PostgreSQL version Unobase is tested on. Then warns about each function no SQL file creates anymore ([removing a function](../database/database-structure.md#removing-a-function)), and about each one visitors can still call though no SQL file says `@public` anymore ([who may call](backend.md#who-may-call-public)), and names the tables without row-level security ([policies](../database/database-structure.md#policies-your-choice-and-the-recommended-way)) |
| `unobase types [--check]` | Writes the project's TypeScript types, the same for the frontend and the backend: its tables, views, composite types and enums and its SQL functions, from the local database, to `unobase.yaml`'s `types.out` (one file, or a list of copies; or `--out <file>`, repeated) ([types.md](../database/types.md)); `--check` fails if a file is not up to date (CI) |
| `unobase flyway install` | Downloads Flyway's command line (the open-source release of the image's version, with its own Java), checks its sha256 and keeps it once for this machine, in the user's cache folder (Windows: `%LOCALAPPDATA%\unobase\flyway`, macOS: `~/Library/Caches/unobase/flyway`, else `~/.cache/unobase/flyway`); prints its path. What an interrupted download left is removed by the next one; an older version's folder stays, delete it when no project uses it. Run anywhere, no project needed: for a CI cache, or before working offline. Already there: nothing downloaded |
| `unobase config [--env <name>] [--format text\|json]` | Shows an environment's settings (`local` by default), and the variables its backend and its migrations run with; refuses when something they require is missing, or when a deployment's address is still an example's ([configuration.md](configuration.md#who-reads-it)) |
| `unobase backend-config [--env <name>]` | Writes the backend's `config.yaml` in its app's `config-dir`, from the Unobase folder: one environment's settings, as `unobase.yaml` and its own file write them (default `local`), `${…}` kept (the backend fills them in at startup: no secret in the file), this machine's services and the migrations' account left out. **`--env` says whose settings are read, not where they go:** always that file, whose first lines name the environment. After `--env production` on your machine, run it again without. The backend reads it, and nothing else: `mountUnobase` finds it one folder above its main script (`backend/config.yaml` for `backend/src/main.ts`; a `config-dir` elsewhere: `mountUnobase(app, { config })` names it); run it before starting the backend, and again after changing `unobase.yaml` ([backend.md](backend.md#its-settings-configyaml)); start it with `UB_ENV` and `UB_DEV_MODE` as always. A deployment whose address is still an example's (`example.com`) is refused |
| `unobase build` | Writes the backend's `content.yaml`, beside its `config.yaml`: your emails (`email.built-in`, `email.custom`, with their HTML files) and your `translations/`, checked. A step of your app's build; on your machine, run it after changing one. They are the same for every environment: one file, in the `config-dir` of each. None: an empty file, so that one you removed isn't sent any more. A `content.yaml` of yours in that folder isn't overwritten: it stops, and says so ([backend.md](backend.md#its-emails-and-translations-contentyaml)) |
| `unobase frontend-config [--env <name>]` | Writes the `config.json` ([client.md](client.md#runtime-configuration-configjson)) of each frontend that has a `config-dir`, in it, from the Unobase folder, with one environment's values (default `local`): `app`, its name; `backendUrl` from the backend's `url`, `storageUrl` from `storage.public-url`, `authClientId` from the frontend's `auth-client-id` (external mode, a frontend with its own client at the login server; empty: the backend's, from `GET /api/auth/config`); `devMode` from `UB_DEV_MODE` (where it runs), never a secret. Another environment's `${…}` come from the variables: only these values'. As for the backend, always the same file |
| `unobase down` | Stops everything; the data stays |
| `unobase db-reset` | Stops everything and **deletes this machine's data**: the database and storage volumes, and the uploaded files of `storage.type: local` (those in the Unobase folder's `data/`; elsewhere, it says where they are). `unobase up` starts again, empty |
| `unobase mcp [<folder>]` | For your AI assistant, which starts it: it reads Unobase's docs and your local database ([below](#your-ai-assistant)) |
| `unobase compose <arguments>` | Any Docker Compose command on the project's services: `unobase compose logs postgres`, `unobase compose ps`, `unobase compose --profile keycloak up -d`. **SQL of your own** on the local database: `unobase compose exec postgres psql`, or with `-c "SELECT …"` |

- **The services are the framework's:** `compose.yaml` comes with `@unobase/cli` and is updated with it, never copied into a project ([Docker](../contributing/development-and-testing.md#docker)). The commands run it with the project's name, its `unobase/` folder, its local settings and its SQL; the project's own `unobase/compose.yaml` (and `compose.override.yaml`), when there, on top. Only services: never the project's backends and frontends, which run on their own.
- **One name, one project on a machine:** Docker knows a project by its name (`unobase.yaml`'s `project`), so a second folder with the same one, a copy or another repository's, would get the first one's database. Every command that uses the services refuses it, and says which folder has the name: give one of them another name, and its own ports. A project you moved or renamed the folder of keeps its data.
- **What a command doesn't have is refused,** an option or an argument: `unobase migrate --env staging` doesn't migrate your own database, it says that `UB_ENV` names the environment.
- **When something is wrong, the last line says what to do:** Docker isn't running; a port is in use, by which project or by another program, and the setting that has it; no database answers; the database was made with another password; a migration doesn't follow what the database ran ([migrations.md](../database/migrations.md#when-a-migration-is-refused)).
- **Your backend runs on its own**, in dev mode on your machine (`UB_DEV_MODE=true`): it reads its `config.yaml`, which `unobase backend-config` writes from the `local` environment ([configuration.md](configuration.md#who-reads-it)).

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
| `config` | `unobase config` |
| `backend-config` | `unobase backend-config`. A backend's `serve` and `dev` can run it first: `"dependsOn": ["shop-unobase:backend-config"]` (this repository's example projects do) |
| `build` | `unobase build`, when the backend has a `config-dir` (not one with a `${…}`, which Nx can't know). Cached: it runs again after any change in the Unobase folder, and Nx puts `content.yaml` back where it is missing. A backend's `build` runs it with `"dependsOn": ["^build"]`, its `serve` and `dev` with `"dependsOn": ["shop-unobase:build"]`. One server for the pages and the API: run it after your app's build, which empties its folder. An HTML file that Git ignores is one Nx doesn't see change |
| `types`, `types-check` | `unobase types`, `--check`: only when `unobase.yaml` has `types.out` |
| `frontend-config` | Nx adds `unobase frontend-config` when a frontend has a `config-dir`, in the project or any environment. If only a named environment sets it, pass `--env=<name>`. A frontend's `serve` and `build` can run it first: `"dependsOn": ["^build", "shop-unobase:frontend-config"]` (this repository's example projects do; `^build` keeps Nx's default) |

- **Its name and tags:** `<project>-unobase` (`unobase.yaml`'s `project`), tagged `project:<project>` and `type:unobase`. Only `build` is cached: the others act on the database or Docker, or write what an environment changes.
- **Target names** are the plugin's options in `nx.json`: `{ "plugin": "@unobase/nx", "options": { "upTargetName": "db-up" } }` (`upTargetName`, `downTargetName`, `migrateTargetName`, `dbResetTargetName`, `configTargetName`, `backendConfigTargetName`, `buildTargetName`, `typesTargetName`, `typesCheckTargetName`, `frontendConfigTargetName`).
- **Your backend depends on it**, so that `nx affected` sees a change to the SQL or the settings: `"implicitDependencies": ["shop-unobase"]` in the backend's `project.json` (or `nx.implicitDependencies` in its `package.json`). Its dev target can start the services first: `"dependsOn": ["shop-unobase:up"]`.
- **`unobase init` doesn't touch `nx.json`:** in an Nx workspace without the plugin, it prints `nx add @unobase/nx`.
- **Ports:** each project of the workspace gets its own block: `unobase init` skips the ports of every other Unobase folder in the monorepo ([configuration.md](configuration.md#ports)).
- **Nx 24.2.1 and later** (the version tested); `@nx/devkit` and `yaml` are its peer dependencies. This repository uses it for its examples (`demo-unobase`…).

## Turborepo

**No plugin:** Turborepo's tasks are your packages' scripts. Add the `unobase` commands to the project's `package.json` (the folder with `unobase/`), each run in `unobase/`, and their tasks to `turbo.json`, never cached (each one acts on the database or Docker):

```jsonc
// apps/my-app/package.json
"scripts": {
  "unobase:up": "cd unobase && unobase up",
  "unobase:down": "cd unobase && unobase down",
  "unobase:migrate": "cd unobase && unobase migrate",
  "unobase:db-reset": "cd unobase && unobase db-reset",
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
| `unobase new function <name>` | `unobase/db/functions/R__2_<next>_<name>.sql`, an exposed function to fill in |
| `unobase new seed <name> [--env …]` | `unobase/db/seeds/shared/R__3_<next>_<name>.sql`, or `unobase/db/seeds/<env>/R__4_…` with `--env local\|staging`, or the project's own environment (its folder is made, and `environments.<env>` added to `unobase.yaml`). Never `--env production`: seeds don't run there ([database-structure.md](../database/database-structure.md#seeds--development-and-test-data-repeatable-never-in-production)) |

`<next>` is one more than the highest migration version, or the next multiple of 10 in the folder (`010`, `020`, …). A name already used in the folder is refused.

## Your AI assistant

**`unobase mcp` lets your AI assistant (Claude Code, Cursor…) read Unobase's docs and your local database.** The assistant starts it: you only name it, in `.mcp.json` in your project folder, the one above `unobase/`. Commit the file, and your whole team has it:

```json
{
  "mcpServers": {
    "unobase": {
      "command": "npx",
      "args": ["--no", "unobase", "mcp", "unobase"]
    }
  }
}
```

The last word is your Unobase folder, from there; `--no` keeps npx from downloading anything when `@unobase/cli` isn't installed yet. Claude Code reads this file, and asks you once before it starts the command; Cursor reads the same lines in `.cursor/mcp.json`. Any other assistant that speaks the [Model Context Protocol](https://modelcontextprotocol.io) needs the same command, in a file of its own.

| Tool | What it answers |
|---|---|
| `read_docs` | A page of these docs, of the version you installed: the assistant doesn't guess, nor read a newer version's |
| `run_sql` | The rows of one SQL query on your local database: at most 100, in 10 seconds. With `user`, a user's email, it runs as a request of theirs: `ub.user_id()` is theirs, and your policies apply. That is how it finds out why somebody's list is empty |

- **It only reads.** The query runs in a read-only transaction, always rolled back, as an account of its own, `ub_mcp`, made on your machine at the first query. To change the database, the assistant writes a file in `unobase/db`, you see it in Git, and you apply it: `unobase migrate` follows `UB_ENV`, so the assistant is told to leave it to you.
- **No secret of Unobase's:** PostgreSQL refuses it the sessions, passwords, tokens and keys. Of the framework's tables, it reads `ub.users`, `files`, `events`, `presence`, `schedules`, `audit_log`, and `jobs` without their payload, where an email has its link or its code. Your own tables it reads whole, so a secret you keep there too.
- **`user` is not the whole request:** it has the user's id, and their roles in `ub.users`. It doesn't have what comes with a login: two-factor (`ub.two_factor()`), an admin acting as the user, or the roles in another provider's token ([external auth](../auth/external-auth.md)). What such a check answers there says nothing about the real request.
- **Only this machine's database**, the one in `unobase-local.yaml`, whatever `UB_ENV` says: never staging's nor production's.
- **What it reads goes to your assistant's provider**, and a row can hold a text written to give the assistant orders. Seeds are fine; think twice before you copy your users' rows to your machine. The answers say that rows are data, not instructions, which helps and guarantees nothing: keep your assistant asking you before it uses `run_sql` or runs a command.

## The commands' own settings

In `unobase.yaml` too, so that they run without flags ([configuration.md](configuration.md#the-projects-configuration-unobaseyaml)). With Nx, a target's flags do the same (the examples' frontends: `unobase types --out ../frontend/src/app/types.ts`).

```yaml
types:
  out: ../shared/types.ts         # or a list: [../frontend/src/app/types.ts, ../backend/src/types.ts]
```

| Key | Used by |
|---|---|
| `types.out` | `types`: the file to write, or a list of files with the same content (a standalone frontend and backend each get a copy). The flag `--out` (repeated) wins |

Their paths are from the Unobase folder, where the command runs and `unobase.yaml` is (`../frontend/…` for the project's `frontend/`), the flags' too.

## Publishing

Every package of Unobase is **released together, with one version**: the client (`@unobase/client`), the backend packages (`@unobase/core`, the features and the framework adapters), `@unobase/cli` and `@unobase/nx` (each depends on `^` that version of the others). The libraries they use are peer dependencies, whose versions the backend chooses ([backend.md](backend.md#versions)). In this repository their `package.json` files point at the TypeScript sources, which Node runs here but not from `node_modules`; `tools/stage-packages.ts` builds what is published, in `dist-packages/`, each package after the ones it depends on (their types come from their `dist/`):

| Package | Contents |
|---|---|
| `@unobase/client` | Its own `package.json`, as it is: the compiled JavaScript and types (`tsconfig.lib.json`), and its sources ([client.md](client.md)) |
| `@unobase/core` | The compiled JavaScript and types (`tsconfig.build.json`), and the framework's SQL (its `sql/` folder, as in this repository: a project's migrate step reads it from `node_modules/@unobase/core/sql`) |
| `@unobase/auth`, `rpc`, `storage`, `realtime`, `jobs`, `email`, `push`, `admin` | The compiled JavaScript and types |
| `@unobase/hono`, `express`, `fastify`, `nestjs` | The compiled JavaScript and types; their framework is a peer dependency |
| `@unobase/openapi` | The same, with the text of the framework's spec (`spec/` in this repository) in the JavaScript |
| `@unobase/cli` | The compiled JavaScript (the `unobase` command) and the services of every project (its `compose/compose.yaml`); it depends on `core` (the SQL) and `openapi` (`types`) |
| `@unobase/nx` | The Nx plugin ([Nx](#nx)), compiled, and its generators, `init` and `project` (`generators.json`, pointing at `dist/`); `nx`, `@nx/devkit` and `yaml` are peer dependencies |

```bash
node tools/stage-packages.ts --pack    # dist-packages/<package> and their .tgz files
```

- **Tested before every release:** CI's standalone-project job publishes the staged packages to a local registry (Verdaccio), types the README's quick start, [Your first table](first-table.md) and [Frontend and backend apart](frontend-and-backend-apart.md) word for word and opens their pages in a browser (`tools/quick-start.ts`), deploys that project as [the guides](../deploy/README.md) say (`tools/deploy-guide.ts`), makes a builder's repository outside this one (the packages from the registry, `unobase init`, a Hono backend as [backend.md](backend.md#your-backend) shows it), starts its services and its backend, and uses it.
- **Released framework migrations stay as they are, from 1.0 on:** CI fails when a file of `framework/packages/core/sql/migrations` in the last release tag was changed since (`tools/check-framework-migrations.ts`); a change is then a new migration. Before 1.0 they are edited in place ([migrations.md](../database/migrations.md#the-frameworks-sql)).
- **Releasing:** set the version in every package's `package.json` (`framework/packages/<package>`, the client included: `tools/stage-packages.ts` refuses different ones), then push the tag `v<version>`: `.github/workflows/publish-packages.yml` checks, builds, smoke-tests and publishes them, with provenance. Or run it by hand (Actions → Publish the packages → Run workflow), on `main`'s versions: a version already on npm is skipped, so it publishes only what is missing.
- **Done when every package installs:** after publishing, the workflow waits up to 15 minutes until each `@unobase/<package>@<version>` can be downloaded from npm and its npm tag (`latest`, `test`) is on that version (`tools/wait-for-npm.ts`), and fails naming the ones that aren't, with npm's answer. npm can accept a package and serve it only minutes later: then check later (`npm view`, `npm dist-tag ls`): a rerun publishes only a package npm never accepted, as it refuses to publish over a version it did.
- **Test versions:** to try a change as builders get it before releasing it, publish every package at a prerelease version from its branch, with no commit: `gh workflow run publish-packages.yml --ref <branch> -f version=<next version>-test.1` (then `test.2`, `test.3`…; a version is published once). It goes under the npm tag `test`, never `latest`: `npm install @unobase/cli` doesn't get it, `@unobase/cli@test` does. The [unobase-tests](https://github.com/gridatek/unobase-tests) run it by hand with the version `test`. From a branch, the release refuses to run without a test version.
- **Authentication:** the `NPM_TOKEN` secret of the repository, an npm access token (granular, read and write on the `@unobase` scope, allowed to publish without two-factor), with provenance (the packages say which workflow run built them). Set it with `gh secret set NPM_TOKEN`; renew it before it expires. A version already on npm is skipped: a release that failed half way runs again.
