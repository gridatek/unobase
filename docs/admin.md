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
| **`admin-frontend`** | The admin app: an Angular app of the framework (`framework/apps/admin-frontend`), the same for every project | Built |
| **`admin-backend`** | Its own backend, apart from the project's (`framework/apps/admin-backend`): the auth and admin pieces on the project's database, in Hono, the same for every project | Built: any mode, its image |

A project that doesn't want an admin uses neither: nothing changes for it.

**Where the admin API comes from** (decided 2026-12-07), the builder's choice:

1. **The admin piece in the project's backend:** `pieces: [..., admin()]`, as the examples do.
2. **The framework's admin backend:** `framework/apps/admin-backend`, run as it is, not copied (`nx serve admin-backend` turns dev mode on; its image, off): the project's backend keeps only the app's API. A backend the builder writes for it is just another backend of theirs (`unobase new backend --with admin`).

## Running it

```bash
npx nx serve admin-frontend                                                # and the admin backend, on the demo's database
UB_ADMIN_PROJECT=projects/shop npx nx serve admin-frontend                 # another project's
UB_ADMIN_BACKEND_URL=http://localhost:10101 npx nx serve admin-frontend    # a project's backend with the admin piece (1)
```

Then open http://localhost:10090: in dev mode, the admin opens without logging in; otherwise it asks for a login (a user with the `admin` role). The dev server forwards `/admin` and `/auth` to the admin backend (`framework/apps/admin-frontend/proxy.conf.mjs`), which `nx serve admin-frontend` starts too (`nx serve admin-backend` alone).

- **The admin backend's settings are the project's:** its `.env`, else `.env.example` (`UB_ADMIN_PROJECT`, the demo by default), environment variables winning. Its port is the one the project's block keeps for it, ending in **08** (10108 for the demo, 10308 for the shop), or `UB_ADMIN_BACKEND_PORT`.
- **The project's database must be up** (`unobase up`), with its migrations applied. The project's backend doesn't need to run.
- **Outside dev mode:** a normal backend of the framework, with the auth and admin pieces. Its image: `docker build -f framework/apps/admin-backend/Dockerfile .` from the repository root, run with the project's settings (database, `UB_AUTH_SECRET`, `UB_APP_URL`…), port 8080. The admin frontend is built like the project frontends: its image (`docker build -f framework/apps/admin-frontend/Dockerfile .`, nginx) forwards `/admin` and `/auth` to `admin-backend:8080`, on the same origin. Its `config.json` says where the backend is (`UB_BACKEND_URL` for the image, written at start; empty: the same origin), and in external mode its client at the login server (`UB_AUTH_CLIENT_ID`) — [deployment.md](deployment.md).
- **Tests:** `framework/apps/admin-backend/test` starts it on a test database, as it runs.

| Page | Shows | Actions |
|---|---|---|
| **Overview** | Users (and the new ones of the last 7 days), failed jobs, emails not sent, files, schedules, the framework's version and its last migration, the project's last migration | |
| **Users** | The newest 100, or a search by address or name: their roles (per app on a login server), verified address, two-factor, created, last seen | Give or take away a role (`ub_auth.grant_role` / `revoke_role`). Not for the users of external mode: their roles come from the login server |
| **Jobs** | The newest 100, by status or kind, with their last error; the schedules | Retry a failed job (now, its attempts back to zero) |
| **Emails** | The `send_email` jobs ([email.md](email.md)): recipient, subject, status, error. Not the body | Retry a failed one |
| **Files** | The newest 100: name, type, size, owner, uploaded | |

## The admin API

The project's backend serves it (`framework/packages/admin/src/routes.ts`): `/admin/overview`, `/admin/users`,
`/admin/users/{id}/roles`, `/admin/jobs`, `/admin/jobs/{id}/retry`, `/admin/schedules`, `/admin/files`.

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
