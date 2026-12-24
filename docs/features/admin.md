# Admin

> Status: built — the admin frontend and the admin backend, for one project, in any mode: a user of the project with
> the admin role, or the developer's machine in dev mode. The next steps below.

The framework keeps state of its own in every project: users and their roles, background jobs, emails, schedules,
files. Reading it with SQL works, but the builder needs to see at a glance that each app is fine, and fix what isn't,
without writing queries.

## The parts

Every project may have two optional parts, next to its backend and frontend, on the same database:

| Part | What | Status |
|---|---|---|
| **`admin-frontend`** | The admin app: an Angular app of the framework (`framework/apps/admin-frontend`), the same for every project, at `/admin/`. Its build ships in `@unobase/admin`, whose feature serves it | Built |
| **`admin-backend`** | Its own backend, apart from the project's (`framework/apps/admin-backend`, published as `@unobase/admin-backend`): the auth and admin features on the project's database, in Hono, the same for every project | Built: any mode |

A project that doesn't want an admin uses neither: nothing changes for it.

**Where the admin comes from**, the builder's choice:

| Option | What runs | In `unobase.yaml` | Example |
|---|---|---|---|
| **1. In the project's backend** | `features: [..., admin()]`: one backend serves the app and the admin, at `backend.url/admin/` (`admin({ page: false })`: the API only) | Nothing: no `admin-backend` | demo, shop, helpdesk |
| **2. The framework's admin backend** | `@unobase/admin-backend`, run as it is, not copied (`npx unobase admin`): the project's backend keeps only the app's API | `admin-backend`: `url`, `port` | accounts: its admin off the login server's address |
| **3. A backend of the builder's** | Their own backend for the admin, `features: [auth(), admin()]`, in the framework they like | `admin-backend`: `url`, `port`, `config-dir` (its folder) | partner: `projects/partner/admin-backend`, Express |

```yaml
admin-backend:
  url: https://admin.partner.company.com   # the admin's address: its page at /admin/
  port: ${PORT:3001}                       # what it listens on
  config-dir: ../admin-backend             # option 3: where unobase backend-config --admin writes its config.yaml
```

- **The admin backend's `config.yaml`** is the project's settings at the admin's own address: `admin-backend.url` and `port` as its `backend.url` and `port`, the same database, the same auth. `unobase backend-config --admin [--env <name>]` writes it in `admin-backend.config-dir`, else `data/admin/`; `unobase admin` writes the local one, then runs option 2.
- **Locally, every example has `admin-backend`** in `unobase-local.yaml` (port ending in **08**): `unobase admin` works for each, whatever its deployed option. In `unobase.yaml`, only accounts and partner have it: deployed, the others' admin is in their backend.
- **Option 3 in Nx:** with `admin-backend.config-dir`, `@unobase/nx` adds `<project>-unobase:admin-backend-config`; the admin backend's `serve` and `dev` depend on it, as the backend's on `backend-config` (`npx nx dev partner-admin-backend`).
- **With an external login (`auth.mode: external`), in every option: register the admin's URL at the login server.** The admin page logs in there with the project's client and comes back to its own `/admin/`: `<backend.url>/admin/` in option 1, `<admin-backend.url>/admin/` in options 2 and 3: add it to that client's redirect and post-logout URIs, or the login server refuses it. The partner's: `http://localhost:10508/admin/`, in accounts' local seed (`projects/accounts/unobase/db/seeds/local/R__4_020_apps.sql`). Option 1 is the same, at `<backend.url>/admin/`.
- **The admin page, `admin-frontend`:** at its backend's `/admin/` by default, which serves its `config.json` (the API there). Two settings when it needs more:
  - **`auth-client-id`, external mode: a client of its own at the login server,** apart from the app's: its own return addresses, its own consent. Registered with `app =>` the app, its tokens carry the app's roles: `register_client('partner-admin', …, 'http://localhost:10501', trusted => false, app => 'partner')` (accounts' local seed; [login-server.md](../auth/login-server.md#registering-an-app)). The partner's admin page uses one.
  - **`url` and `config-dir`, hosted on its own** (a CDN, static files: `@unobase/admin`'s `app/`): `unobase frontend-config --admin` writes its `config.json` in `config-dir` (its API: `admin-backend.url`, else `backend.url`), and the backend allows the page's origin (CORS), as a `cors-origins` frontend's. `@unobase/nx` adds `<project>-unobase:admin-frontend-config`.

## Running it

In a builder's project (its `unobase/` made by `unobase init`), nothing to install or build:

```bash
npx unobase admin       # in unobase/: up, then the admin on the project's database, dev mode on: http://localhost:10108/admin/
```

The admin backend comes from npm (`@unobase/admin-backend`, the project's if installed, else the CLI's version through
`npx`), and the page with it (`@unobase/admin`'s `app/`): builders get the admin frontend's build, never its code.
Updating them is updating the `@unobase` packages.

In this repository, to work on the admin:

```bash
npx nx serve admin-frontend           # and the admin backend (unobase admin), on the demo's database
npx nx serve admin-frontend -c shop   # another example's: demo, shop, helpdesk, partner, accounts, react
```

Then open http://localhost:10090/admin/ (the page, rebuilt on changes): in dev mode, the admin opens without logging in; otherwise it asks for a login (a user with the `admin` role). The dev server forwards `/admin/api` and `/api/auth` to that project's local `admin-backend.url`, else its `backend.url` (`framework/apps/admin-frontend/proxy.conf.mjs`, by the configuration it runs with), and starts its admin backend with the same configuration (`nx serve admin-backend -c shop` alone). No variable to set. `nx build admin-frontend` writes the build where the admin feature serves it from: `framework/packages/admin/app` (not in git).

- **The admin backend's settings are the project's,** in a `config.yaml` like a project's backend, never `unobase.yaml`: its argument names the file, and `unobase admin` writes it one from the project's local environment (in `admin-backend.config-dir`, else `data/admin/` of the Unobase folder); `nx serve admin-backend` runs `unobase admin` for the demo. Its address is the local `admin-backend`, its port ending in **08** (10108 for the demo, 10308 for the shop).
- **The project's database must be up** (`unobase admin` runs `unobase up` first), with its migrations applied. The project's backend doesn't need to run.
- **Outside dev mode:** a normal backend of the framework, with the auth and admin features, run with the project's settings (database, `auth.secret`, `frontend.url`…): `unobase backend-config --admin --env <name>` writes its `config.yaml` ([deployment.md](../deploy/README.md)).
- **The page apart:** the admin frontend is built like the project frontends (`nx build admin-frontend`); its `config.json` (`/admin/config.json`) says where the admin backend is.
- **Tests:** `framework/apps/admin-backend/test` starts it on a test database, as it runs, page included; CI's standalone-project job runs `npx unobase admin` from the packages, as builders get them.

| Page | Shows | Actions |
|---|---|---|
| **Overview** | Users (and the new ones of the last 7 days), failed jobs, emails not sent, files, schedules, the framework's version and its last migration, the project's last migration | |
| **Users** | The newest 100, or a search by address or name: their roles (per app on a login server), verified address, two-factor, banned or not, created, last seen; a user's sessions | Give or take away a role; create, ban or delete a user, end their sessions, set their password, act as them ([below](#the-users)). Not for the users of external mode: the login server has them |
| **Jobs** | The newest 100, by status or kind, with their last error; the schedules | Retry a failed job (now, its attempts back to zero) |
| **Emails** | The `send_email` jobs ([email.md](email.md)): recipient, subject, status, error. Not the body | Retry a failed one |
| **Files** | The newest 100: name, type, size, owner, uploaded | |

## The users

What an admin does with them is Better Auth's [admin plugin](https://better-auth.com/docs/plugins/admin), on in every backend that has accounts. The page calls it with Better Auth's own client, and so can yours:

```ts
import { adminClient } from 'better-auth/client/plugins';

const authClient = createAuthClient({ ...client.authOptions, plugins: [adminClient()] });
await authClient.admin.banUser({ userId, banReason: 'Spam', banExpiresIn: 7 * 24 * 60 * 60 });
```

| Action | What happens |
|---|---|
| **Ban**, for a time or until lifted | Logged out everywhere at once: open pages, live connections, the apps of a [login server](../auth/login-server.md) (those without back-channel logout: within 5 minutes). Every login is refused, on every backend of the project (`BANNED_USER`) |
| **End a session**, or all | The same, without the ban |
| **Create a user** | With a password, or without: they choose one with "forgot password" |
| **Set a password** | The user gets the `password-changed` email; reset links asked before stop working. Their sessions stay: end them too if someone else has the account |
| **Delete** | As when the user does it ([account.md](../auth/account.md#deleting-the-account)): refused with `ACCOUNT_IN_USE` while a table of yours keeps them; their files go; an email says it is done |
| **Act as a user** | The admin's browser becomes that user, for SQL too, an hour at most; then back to the admin. Never as another admin. In `getSession()`, `session.impersonatedBy` is the admin's id: your app can show it |
| **Roles** | `setRole`, by Better Auth's client; the same roles as `ub.grant_role` ([authentication.md](../auth/authentication.md#roles)) |

- **A page of your own app for it:** Better Auth UI's, for React, as in `projects/react` (`/admin/users`). Your backend then has `admin({ page: false })`, the endpoints without our page.
- **For a user with the `admin` role, logged in,** in dev mode too. With [two-factor required](../auth/two-factor.md#requiring-it) for admins, once they passed it.
- **At `/api/auth/admin/*`, only where the admin feature is:** when the admin has its own backend, the app's answers 404 there.
- **Acting as a user** needs the admin at the app's own backend (option 1): the browser's session there is the app's. With an admin backend at another address, only that address sees the user.

## The admin API

The admin feature serves it (`framework/packages/admin/src/routes.ts`), under `/admin/api/`: `overview`, `users`,
`users/{id}/roles`, `jobs`, `jobs/{id}/retry`, `schedules`, `files`. The rest of `/admin/` is the page, open to
all: it holds no data.

- **For a user of the project with the `admin` role**, logged in like any user: in the admin
  frontend (email and password, then two-factor if on; in external mode, at the login server), or with a token. Not logged in: 401; without the role: 403.
  Give the role like any other ([authentication.md](../auth/authentication.md#roles)):
  `SELECT ub.grant_role(id, 'admin') FROM ub.users WHERE email = 'me@example.com';`
- **In dev mode on your machine, without logging in:** in the `local` environment (`UB_ENV`), requests from a loopback address (`127.0.0.1`, `::1`) that didn't come through a proxy (no `Forwarded`, `X-Forwarded-For` or `X-Real-IP` header: a proxy on the same machine, such as Caddy or nginx, connects from loopback whoever the browser is). Dev mode in another environment, to debug a deployment, still asks for a login.
  Dev mode's port may be reachable from the network: from there, the role is needed.
- **What is Better Auth's isn't there:** banning, sessions, passwords ([above](#the-users)). `users/{id}/roles` also gives a role in one app of a login server, and works in dev mode without a login.
- **Reads the framework's tables directly** (the application account owns them): no SQL of its own.
- **In the OpenAPI document** (`framework/packages/openapi/spec/openapi.yaml`, tag `admin`): the admin's integration test checks each answer against it.

## Next steps

Built when they prove useful:

1. **Admin accounts apart from the app's users**, if the `admin` role proves too little: the builder of a game may
   not want to be one of its players. For now, the admin is a user of the project with the
   `admin` role, and each action is done as that user.
2. **Staff of an app** (support, moderators) get the project's own pages, built on its roles.
