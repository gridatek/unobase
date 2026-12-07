# Admin

> Status: first step — the admin frontend, for one project, on the developer's machine. Decided 2026-12-07; the next
> steps below.

The framework keeps state of its own in every project: users and their roles, background jobs, emails, schedules,
files. Reading it with SQL works, but the builder needs to see at a glance that each app is fine, and fix what isn't,
without writing queries.

## The parts

Every project may have two optional parts, next to its backend and frontend, on the same database:

| Part | What | Status |
|---|---|---|
| **`admin-frontend`** | The admin app: an Angular app of the framework (`framework/apps/admin-frontend`), the same for every project | Built |
| **`admin-backend`** | Its own backend, apart from the project's (`framework/apps/admin-backend`, empty for now) | Later: for now the admin frontend uses the project's backend (its `/admin/...` API) |

A project that doesn't want an admin uses neither: nothing changes for it.

## Running it

With the project's backend in dev mode (`unobase dev`, or its Nx serve target):

```bash
npx nx serve admin-frontend                                          # the demo's backend (port 10101)
UB_ADMIN_BACKEND_URL=http://localhost:10301 npx nx serve admin-frontend  # another project's, e.g. the shop
```

Then open http://localhost:10090. The dev server forwards `/admin` to the backend (`framework/apps/admin-frontend/proxy.conf.mjs`).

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

- **Dev mode only, from this machine only.** It has no login of its own yet, so it answers only requests from a
  loopback address (`127.0.0.1`, `::1`): dev mode's port may be reachable from the network. With dev mode off (Docker
  images, servers) it answers 404, like `/docs`.
- **Reads the framework's tables directly** (the application account owns them): no SQL of its own.
- **Not in the OpenAPI document yet:** it may change while the admin takes shape.

## Next steps

Decided with the first step, built when it has proven useful:

1. **`admin-backend`:** the admin's own backend on the project's database, so the admin works outside dev mode and
   the project's backend keeps only the app's API.
2. **A login for the admin.** The builder is not a user of their apps (a builder of games may not play them, and must
   not appear as a player): the admin has its own account, and each action knows who did it.
3. **App roles stay the project's** ([authentication.md](authentication.md#roles)): admin access is not a role in the
   project. Staff of an app (support, moderators) get the project's own pages, built on its roles.
