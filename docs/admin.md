# Admin

> Status: first step — a page for one project, on the developer's machine. Decided 2026-12-07; the next steps below.

The framework keeps state of its own in every project: users and their roles, background jobs, emails, schedules,
files. Reading it with SQL works, but the builder of several apps needs to see at a glance that each one is fine, and
fix what isn't, without writing queries.

## The page: `/admin`, in dev mode

Every backend serves it in dev mode, like the API documentation (`/docs`): run `unobase dev`, then open
`http://localhost:<backend port>/admin` (10101 for the demo).

| Tab | Shows | Actions |
|---|---|---|
| **Overview** | Users (and the new ones of the last 7 days), failed jobs, emails not sent, files, schedules, the framework's version and its last migration, the project's last migration | |
| **Users** | The newest 100, or a search by address or name: their roles (per app on a login server), verified address, two-factor, created, last seen | Give or take away a role (`ub_auth.grant_role` / `revoke_role`). Not for the users of external mode: their roles come from the login server |
| **Jobs** | The newest 100, by status or kind, with their last error; the schedules | Retry a failed job (now, its attempts back to zero) |
| **Emails** | The `send_email` jobs ([email.md](email.md)): recipient, subject, status, error. Not the body | Retry a failed one |
| **Files** | The newest 100: name, type, size, owner, uploaded | |

- **Dev mode only, from this machine only.** It has no login of its own yet, so it answers only requests from a
  loopback address (`127.0.0.1`, `::1`): dev mode's port may be reachable from the network. With dev mode off
  (Docker images, servers) it answers 404, like `/docs`.
- **One file, no dependencies:** `framework/spec/admin.html`, which calls the API next to it.
- **The API** (`/admin/overview`, `/admin/users`, `/admin/users/{id}/roles`, `/admin/jobs`, `/admin/jobs/{id}/retry`,
  `/admin/schedules`, `/admin/files`): `framework/backend-node/src/admin/routes.ts`. Not in the OpenAPI document yet:
  it may change while the page takes shape.

## Next steps

Decided with the first step, built when it has proven useful:

1. **Outside dev mode:** the admin API served by every backend, behind a login. The builder is not a user of their
   apps (a builder of games may not play them, and must not appear as a player): the admin UI has its own account and
   signs short tokens that each project trusts (`UB_ADMIN_ISSUER`, like [external mode](external-auth.md) trusts a
   login server). No secret in the projects, and each action knows who did it.
2. **The admin UI as a Docker image:** the same page, outside the backends, for one project and then several: the
   builder sees all their apps on one screen.
3. **App roles stay the project's** ([authentication.md](authentication.md#roles)): admin access is not a role in the
   project. Staff of an app (support, moderators) get the project's own pages, built on its roles.
