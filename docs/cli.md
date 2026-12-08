# The `unobase` command

> Status: built — creating a project (`create`: in its own repository, or inside this one), running it (`up`, `migrate`, `dev`, `api-types`, `down`, `db-reset`), creating SQL files (`new …`) and generating the backend (`new backend`, in Hono, Express or Fastify). `@unobase/cli` and the backend packages are ready to publish to npm ([Publishing](#publishing));

See also: [development-and-testing.md](development-and-testing.md) · [migrations.md](migrations.md) · [database-structure.md](database-structure.md)

## Decisions

- **One command for everything a project needs**, so Nx is optional: in this repository the Nx targets of a project's parts just call it (`nx run demo-unobase:up` runs `unobase up`).
- **An npm package**, `@unobase/cli` (`framework/packages/cli`), giving the `unobase` command. In this repository: `npx unobase …`.
- **It works on a project folder:** the one it is run in (or a folder inside it), or `--project <folder>` (`-C`). A project folder has its Unobase folder, like Supabase's `supabase/`: `unobase.yaml` (the project, the app's settings) and `unobase-local.yaml` (what differs on this machine), `db/` (the SQL), and the project's own services if it has some (`compose.yaml`). It is `unobase/` when `unobase create` makes it; any name works, as the folder with `unobase.yaml` is the one (one per project). The rest of the folder is the builder's: backends, frontends.
- **Settings come from the project's `unobase/` files**, never from the command's own config: its name and the app's settings (`unobase.yaml`), what an environment changes (`unobase-local.yaml`: its ports in `local`) ([configuration.md](configuration.md#the-projects-configuration-unobaseyaml)). The backend reads it itself; the command gives Docker Compose the local values, as variables.

## Creating a project

**Backend only**: the frontend is the developer's, calling the API with the [client](client.md). Where it runs decides the layout.

**In its own repository** (anywhere but this repository):

```bash
npx @unobase/cli create my-app
cd my-app
npm install                                 # the @unobase packages and the unobase command, from npm
npx unobase dev
```

`my-app/` gets a `package.json` (the backend is a workspace, `@unobase/cli` a dev dependency; with npm it has the versions of everything the backend uses, which lists them at `*`; with pnpm, Yarn and Bun, their catalog: [Versions](backend.md#versions)), and a `.gitignore`. It uses port block 1 (10100–10199): nothing tells which blocks other projects use, and `.env` changes them.

**Package managers: npm, pnpm, Yarn and Bun** (Yarn 2 and later: Yarn 1 has no `dlx`). The project is made for the one that runs `create`, or the one `--package-manager npm|pnpm|yarn|bun` names:

```bash
pnpm dlx @unobase/cli create my-app        # or: yarn dlx @unobase/cli create my-app, bunx @unobase/cli create my-app
cd my-app
pnpm install
pnpm exec unobase dev
```

| | npm | pnpm | Yarn | Bun |
|---|---|---|---|---|
| Workspaces | `workspaces` in `package.json` | `pnpm-workspace.yaml` | `workspaces` in `package.json` | `workspaces.packages` in `package.json` |
| The versions ([backend.md](backend.md#versions)) | The root `package.json`; the backends list everything at `*` | The catalog of `pnpm-workspace.yaml`; the root and the backends list everything at `catalog:` | The catalog of `.yarnrc.yml`, the same way | The catalog of the root `package.json` (`workspaces.catalog`), the same way |
| Its own settings | | `packageManager: pnpm@<version>` (the one that ran `create`, else 12.26.0) | `packageManager: yarn@<version>` (else 4.19.0); `.yarnrc.yml`: `nodeLinker: node-modules` (Node runs the backend, Compose mounts the framework's SQL from `node_modules`), and `@unobase/*` exempt from Yarn's one-day minimum age (`npmPreapprovedPackages`) | `packageManager: bun@<version>` (else 1.4.5) |
| The commands it is told (README, next steps) | `npm install`, `npx unobase …` | `pnpm install`, `pnpm exec unobase …` | `yarn install`, `yarn exec unobase …` | `bun install`, `bun x unobase …` |

`unobase new backend` adds to the workspaces and the catalog, keeping the versions already there. The other commands read the package manager from the project (`packageManager`, else its files): `unobase admin` runs an admin backend that isn't installed with `npx`, `pnpm dlx`, `yarn dlx` or `bun x`. Another package manager (Yarn 1) gets npm's project, and `create` says so. Which one runs, and each one's commands, come from [package-manager-detector](https://github.com/antfu-collective/package-manager-detector).

**Bun is the package manager only:** Node runs the backend and the `unobase` command (`bun x` runs a command with Node when it is written for Node).

**Yarn's minimum age:** Yarn holds back a version published less than a day ago (`npmMinimalAgeGate`). The project exempts the `@unobase` packages, but `yarn dlx @unobase/cli create` runs outside it: on a release's first day, `YARN_NPM_MINIMAL_AGE_GATE=0 yarn dlx @unobase/cli create my-app`.

Tested as builders get it by [unobase-tests](https://github.com/klagrida/unobase-tests): npm (testcase1, 3, 4), pnpm (testcase2), Yarn (testcase5), Bun (testcase6).

**Inside this repository** (`projects/<name>`):

```bash
npx unobase create my-shop
npm install                                 # links the new backend to the @unobase packages
cd projects/my-shop && npx unobase dev
```

What a project gets:

| What | Contents |
|---|---|
| `unobase/db/` | Only the project's SQL: an empty `migrations/` (its first migration is `V1`), a `protected.realtime_authorize` hook that refuses every channel but the user's, empty `policies/` and `seeds/` folders. The framework's SQL (auth, storage, realtime, jobs, email) is not copied: it comes with the framework and is applied first ([migrations.md](migrations.md#the-frameworks-sql)) |
| `backend/` | The backend, as `unobase new backend` makes it ([below](#generating-the-backend)): Hono (or Express, Fastify, NestJS) with every piece, the project's settings, ready for its own routes. `create` takes the same options: `--framework`, `--with`, `--dir` |
| `unobase/unobase.yaml`, `unobase-local.yaml` | `unobase.yaml`: the project's name and the app's settings, every environment's, with the secrets a deployment provides as `${NAME}`, to fill in ([configuration.md](configuration.md#the-projects-configuration-unobaseyaml)). `unobase-local.yaml`: what differs on this machine, its **ports**, the first free ones (`--ports <block>` to choose; edit them later, [configuration.md](configuration.md#ports)), its own database accounts and bucket, and `app-url` and `cors-origins` at the block's frontend port (`…00`) |
| `backend/openapi.yaml` | Empty: the backend's own endpoints go there ([openapi.md](openapi.md)). Each backend has its own |
| `README.md` | How to run and grow it |
| `unobase/project.json` | Inside this repository: the project's folder is no Nx project, its parts are. `my-shop-unobase`: `up`, `down`, `migrate`, `db-reset`; the backends depend on it (a change to its SQL or configuration affects them in `nx affected`). The backend: `dev` (`nx run my-shop-backend:dev`) |

Inside this repository, the backend joins the npm workspaces (`package.json`), so it uses the local framework code.

## Generating the backend

```bash
unobase new backend [--framework hono|express|fastify|nestjs] [--with auth,rpc,…] [--dir backend]
```

Generates the project's backend **once**: then it's the developer's code, and the framework updates its packages, never its files ([architecture.md](architecture.md#the-backend-split-into-packages-and-a-generator-per-framework)).

- **`--framework`:** `hono` (the default), `express`, `fastify` or `nestjs`: the app in that framework, with its adapter (`@unobase/<framework>`; NestJS uses `@unobase/express`, plus a module and the hook that compiles its decorators: [backend.md](backend.md#nestjs)).
- **`--with`:** the pieces, comma-separated: `auth`, `rpc`, `storage`, `realtime`, `jobs`, `email` (needs `jobs`), `openapi` (needs `rpc`), `admin`; `all` (the default) or `none`. Its `package.json` has `@unobase/core` and only those packages; its `main.ts` starts only them ([backend.md](backend.md#pieces)).
- **`--dir`:** its folder, `backend` by default. Another one is written in `unobase/unobase.yaml` (`backend: …`), for `unobase dev`.
- It writes `package.json`, `tsconfig.json` and `src/main.ts` (inside this repository, a `project.json` too), and adds the folder to the workspaces (`package.json`'s, or `pnpm-workspace.yaml`). Outside this repository, the project also gets the versions of what the backend uses and it lacked (those already there are kept): in the root `package.json` (npm, the backend lists them at `*`) or the catalog (pnpm, Yarn, Bun, at `catalog:`). The folder must not exist. Then: `npm install` (`pnpm install`, `yarn install`, `bun install`).

## Running a project

| Command | What it does |
|---|---|
| `unobase up` | Starts the development services (every service without a profile: PostgreSQL, RustFS, Mailpit), then runs the migrations |
| `unobase migrate [--flyway]` | Applies the framework's SQL, then `unobase/db/`, to the database (Flyway, [migrations.md](migrations.md)); run it after changing a SQL file. `--flyway`: with the Flyway command line on the `PATH` instead of Docker ([without Docker](migrations.md#without-docker-unobase-migrate---flyway)) |
| `unobase dev` | `up`, then the backend (`backend/`, or `unobase.yaml`'s `backend`) with dev mode on, restarted on code changes (`node --watch`) |
| `unobase admin` | `up`, then the framework's admin on the project's database, with dev mode on: the admin backend and the admin frontend, at `http://localhost:<services.admin>/admin/` ([admin.md](admin.md)). `@unobase/admin-backend`: the project's if installed, else the one of the CLI's version, through `npx` |
| `unobase api-types [--check]` | Writes the TypeScript types of the SQL functions and of the project's endpoints, from the local database ([openapi.md](openapi.md#typescript-types-for-the-client)); `--check` fails if the file is not up to date (CI) |
| `unobase config [--env <name>] [--format text\|json]` | Shows an environment's settings as the backend reads them (`local` by default), and the variables its deployment provides; refuses when something it requires is missing ([configuration.md](configuration.md#who-reads-it)) |
| `unobase down` | Stops everything; the data stays |
| `unobase db-reset` | Stops everything and **deletes the data** (the database and storage volumes) |
| `unobase compose <arguments>` | Any Docker Compose command on the project's services: `unobase compose logs postgres`, `unobase compose ps`, `unobase compose --profile keycloak up -d` |

- **The services are the framework's:** `compose.yaml` comes with `@unobase/cli` and is updated with it, never copied into a project ([Docker](development-and-testing.md#docker)). The commands run it with the project's name, its `unobase/` folder, its local settings and its SQL; the project's own `unobase/compose.yaml` (and `compose.override.yaml`), when there, on top. Only services: never the project's backends and frontends, which run on their own (`unobase dev`).
- `dev` runs the backend in dev mode; it reads the project's settings itself, its `local` environment ([configuration.md](configuration.md#who-reads-it)). `admin` does the same for the admin backend, naming the project's file (`UB_CONFIG_FILE`).

## Creating SQL files

Each command creates a file with the next number ([database-structure.md](database-structure.md), "Naming") and a starting content to fill in. Names are turned into snake_case (`"Add invoices"` → `add_invoices`).

| Command | File |
|---|---|
| `unobase new migration <name>` | `unobase/db/migrations/V<next>__<name>.sql` |
| `unobase new function <name>` | `unobase/db/functions/R__1_<next>_<name>.sql`, an exposed function to fill in |
| `unobase new policy <name>` | `unobase/db/policies/R__2_<next>_<name>.sql`, an example policy in comments |
| `unobase new seed <name> [--env …]` | `unobase/db/seeds/shared/R__3_<next>_<name>.sql`, or `unobase/db/seeds/<env>/R__4_…` with `--env local\|staging\|production`, or the project's own environment (its folder is made, and `environments.<env>` added to `unobase.yaml`) |

`<next>` is one more than the highest migration version, or the next multiple of 10 in the folder (`010`, `020`, …). A name already used in the folder is refused.

## The commands' own settings

In `unobase.yaml` too, so that they run without flags ([configuration.md](configuration.md#the-projects-configuration-unobaseyaml)). With Nx, a target's flags do the same (the examples' frontends: `unobase api-types --out frontend/src/app/api-types.ts --name DemoFunctions`).

```yaml
backend: api-server

api-types:
  out: frontend/src/app/api-types.ts
  name: AppFunctions
```

| Key | Used by |
|---|---|
| `backend` | `dev`, `api-types`: the backend's folder, when it isn't `backend` (`new backend --dir` writes it) |
| `api-types.out`, `api-types.name` | `api-types`: the file to write, and the name of the function map. Flags `--out` and `--name` win |
| `api-types.endpoints` | `api-types`: the name of the endpoint map, from the backend's `openapi.yaml` (flag `--endpoints`) |

Their paths are from the project's folder (`frontend/…`, not `../frontend/…`).

## From an older version

The commands say what to move when they find a project made by an older version.

- **Made by 0.5** (`infra/` and `db/` side by side): move `db/` into `unobase/`.
- **Made before 0.5** (`compose.yaml` and `.env` in the project's folder): move `db/` into `unobase/`.
- **Then the settings** (`.env.example`, `.env`, `unobase.json`): into `unobase/unobase.yaml` and `unobase-local.yaml` (`unobase create` in another folder writes them to start from): each environment's settings under its keys, secrets as `${NAME}` ([configuration.md](configuration.md#the-projects-configuration-unobaseyaml)). Then delete the old `.env`: nothing reads it.
- **Then `compose.yaml`:** its services are the framework's now ([Running a project](#running-a-project)). Delete it, or keep in `unobase/compose.yaml` only the services you added (a frontend…), without `name:`; their paths are from `unobase/`.
- **Inside this repository**, the Nx projects `<project>-db` and `<project>-infra` are one now, `<project>-unobase` (`unobase/project.json`), and a backend's `serve` is `node --watch src/main.ts`: its `src/main.ts` names the project's `unobase.yaml` (`config:`).

## Publishing

Every package of Unobase is **released together, with one version**: the client (`@unobase/client`), the backend packages (`@unobase/core`, the pieces and the framework adapters), the admin (`@unobase/admin-backend`) and `@unobase/cli` (each depends on `^` that version of the others, and the templates too). The libraries they use are peer dependencies, whose versions the backend chooses ([backend.md](backend.md#versions)). In this repository their `package.json` files point at the TypeScript sources, which Node runs here but not from `node_modules`; `tools/stage-packages.ts` builds what is published, in `dist-packages/`, each package after the ones it depends on (their types come from their `dist/`):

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

```bash
node tools/stage-packages.ts --pack    # dist-packages/<package> and their .tgz files
```

- **Tested before every release:** CI's standalone-project job publishes the staged packages to a local registry (Verdaccio), creates a project with `npx @unobase/cli create` outside the repository, starts its services and its backend, and uses it.
- **Released framework migrations stay as they are, from 1.0 on:** CI fails when a file of `framework/packages/core/sql/migrations` in the last release tag was changed since (`tools/check-framework-migrations.ts`); a change is then a new migration. Before 1.0 they are edited in place ([migrations.md](migrations.md#the-frameworks-sql)).
- **Releasing:** set the version in every package's `package.json` (`framework/packages/<package>`, the client included, and `framework/apps/admin-backend`: `tools/stage-packages.ts` refuses different ones), then push the tag `v<version>`: `.github/workflows/publish-packages.yml` checks, builds, smoke-tests and publishes them, with provenance. Or run it by hand (Actions → Publish the packages → Run workflow), on `main`'s versions: a version already on npm is skipped, so it publishes only what is missing.
- **Test versions:** to try a change as builders get it before releasing it, publish every package at a prerelease version from its branch, with no commit: `gh workflow run publish-packages.yml --ref <branch> -f version=0.4.0-test.1` (then `test.2`, `test.3`…; a version is published once). It goes under the npm tag `test`, never `latest`: `npm install @unobase/cli` doesn't get it, `@unobase/cli@test` does. The [unobase-tests](https://github.com/klagrida/unobase-tests) run it by hand with the version `test`. From a branch, the release refuses to run without a test version.
- **Authentication:** the `NPM_TOKEN` secret of the repository, an npm access token (granular, read and write on the `@unobase` scope, allowed to publish without two-factor), with provenance (the packages say which workflow run built them). Set it with `gh secret set NPM_TOKEN`; renew it before it expires. A version already on npm is skipped: a release that failed half way runs again.

## Later

