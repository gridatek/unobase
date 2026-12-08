# Admin

> Status: built — the admin frontend and the admin backend, for one project, in any mode: a user of the project with
> the admin role, or the developer's machine in dev mode. Decided 2026-12-07; the next steps below.

The framework keeps state of its own in every project: users and their roles, background jobs, emails, schedules,
files. Reading it with SQL works, but the builder needs to see at a glance that each app is fine, and fix what isn't,
without writing queries.

## The parts

Every project may have two optional parts, next to its backend and frontend, on the same database:

| Part | What | Status |
|---|---|---|
| **`admin-frontend`** | The admin app: an Angular app of the framework (`framework/apps/admin-frontend`), the same for every project, at `/admin/`. Its build ships in `@unobase/admin`, whose piece serves it | Built |
| **`admin-backend`** | Its own backend, apart from the project's (`framework/apps/admin-backend`, published as `@unobase/admin-backend`): the auth and admin pieces on the project's database, in Hono, the same for every project | Built: any mode, its image |

A project that doesn't want an admin uses neither: nothing changes for it.

**Where the admin comes from** (decided 2026-12-07), the builder's choice:

1. **The admin piece in the project's backend:** `pieces: [..., admin()]`, as the examples do. The backend then serves the admin at `/admin/` too (`admin({ page: false })`: the API only).
2. **The framework's admin backend:** `npx unobase admin`, run as it is, not copied: the project's backend keeps only the app's API. A backend the builder writes for it is just another backend of theirs (`unobase new backend --with admin`).

## Running it

In a builder's project (made with `npx @unobase/cli create`), nothing to install or build:

```bash
npx unobase admin       # up, then the admin on the project's database, dev mode on: http://localhost:10108/admin/
```

The admin backend comes from npm (`@unobase/admin-backend`, the project's if installed, else the CLI's version through
`npx`), and the page with it (`@unobase/admin`'s `app/`): builders get the admin frontend's build, never its code.
Updating them is updating the `@unobase` packages.

In this repository, to work on the admin:

```bash
npx nx serve admin-frontend                                                # and the admin backend, on the demo's database
UB_ADMIN_BACKEND_URL=http://localhost:10101 npx nx serve admin-frontend    # a project's backend with the admin piece (1)
# Another project's: its admin backend, then the page on its port (ending in 08)
npx unobase admin -C projects/shop
UB_ADMIN_BACKEND_PORT=10308 npx nx serve admin-frontend --exclude-task-dependencies
```

Then open http://localhost:10090/admin/ (the page, rebuilt on changes): in dev mode, the admin opens without logging in; otherwise it asks for a login (a user with the `admin` role). The dev server forwards `/admin/api` and `/auth` to the admin backend (`framework/apps/admin-frontend/proxy.conf.mjs`), which `nx serve admin-frontend` starts too (`nx serve admin-backend` alone). `nx build admin-frontend` writes the build where the admin piece serves it from: `framework/packages/admin/app` (not in git).

- **The admin backend's settings are the project's,** from its environment only, like a project's backend: `unobase admin` gives it the project's `unobase/.env` (else `unobase/.env.example`) and `unobase/db/` folder; `nx serve admin-backend` the demo's (Node reads its `unobase/.env`). Environment variables win. Its port is the one the project's block keeps for it, ending in **08** (10108 for the demo, 10308 for the shop), or `UB_ADMIN_BACKEND_PORT`.
- **The project's database must be up** (`unobase admin` runs `unobase up` first), with its migrations applied. The project's backend doesn't need to run.
- **Outside dev mode:** a normal backend of the framework, with the auth and admin pieces. Its image, page included: `docker build -f framework/apps/admin-backend/Dockerfile .` from the repository root, run with the project's settings (database, `UB_AUTH_SECRET`, `UB_APP_URL`…), port 8080; or `unobase-admin-backend` (the npm package's command) with `UB_DEV_MODE=false`.
- **The page apart:** the admin frontend is built like the project frontends. Its own image (`docker build -f framework/apps/admin-frontend/Dockerfile .`, nginx) serves it at `/admin/` and forwards `/admin/api` and `/auth` to `admin-backend:8080`, on the same origin. Its `config.json` (`/admin/config.json`) says where the backend is (`UB_BACKEND_URL` for the image, written at start; empty: the same origin), and in external mode its client at the login server (`UB_AUTH_CLIENT_ID`) — [deployment.md](deployment.md).
- **Tests:** `framework/apps/admin-backend/test` starts it on a test database, as it runs, page included; CI's standalone-project job runs `npx unobase admin` from the packages, as builders get them.

| Page | Shows | Actions |
|---|---|---|
| **Overview** | Users (and the new ones of the last 7 days), failed jobs, emails not sent, files, schedules, the framework's version and its last migration, the project's last migration | |
| **Users** | The newest 100, or a search by address or name: their roles (per app on a login server), verified address, two-factor, created, last seen | Give or take away a role (`ub_auth.grant_role` / `revoke_role`). Not for the users of external mode: their roles come from the login server |
| **Jobs** | The newest 100, by status or kind, with their last error; the schedules | Retry a failed job (now, its attempts back to zero) |
| **Emails** | The `send_email` jobs ([email.md](email.md)): recipient, subject, status, error. Not the body | Retry a failed one |
| **Files** | The newest 100: name, type, size, owner, uploaded | |

## The admin API

The admin piece serves it (`framework/packages/admin/src/routes.ts`), under `/admin/api/`: `overview`, `users`,
`users/{id}/roles`, `jobs`, `jobs/{id}/retry`, `schedules`, `files`. The rest of `/admin/` is the page, open to
all: it holds no data.

- **For a user of the project with the `admin` role** (decided 2026-12-07), logged in like any user: in the admin
  frontend (email and password, then two-factor if on; in external mode, at the login server), or with a token. Not logged in: 401; without the role: 403.
  Give the role like any other ([authentication.md](authentication.md#roles)):
  `SELECT ub_auth.grant_role(id, 'admin') FROM ub_auth.users WHERE email = 'me@example.com';`
- **In dev mode, from this machine, without logging in:** requests from a loopback address (`127.0.0.1`, `::1`).
  Dev mode's port may be reachable from the network: from there, the role is needed.
- **Reads the framework's tables directly** (the application account owns them): no SQL of its own.
- **Not in the OpenAPI document yet:** it may change while the admin takes shape.

## Next steps

Decided with the first step, built when it has proven useful:

1. **Admin accounts apart from the app's users**, if the `admin` role proves too little: the builder of a game may
   not want to be one of its players. Until then (decided 2026-12-07), the admin is a user of the project with the
   `admin` role, and each action is done as that user.
2. **Staff of an app** (support, moderators) get the project's own pages, built on its roles.
