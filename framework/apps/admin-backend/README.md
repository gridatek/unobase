# @unobase/admin-backend

The admin of a [Unobase](https://github.com/klagrida/unobase) project: the state the framework keeps in its database (users and their roles, background jobs, emails, schedules, files), at a glance, with the actions to fix what isn't fine. The admin backend, in Hono, with the auth and admin pieces, and the admin frontend at `/admin/`. The framework's app, the same for every project: run it, don't copy it.

In a project made with `npx @unobase/cli create`, with its database up:

```bash
npx unobase admin     # dev mode, on the project's database: http://localhost:10108/admin/
```

- **Who gets in:** a user of the project with the `admin` role (`SELECT ub_auth.grant_role(id, 'admin') FROM ub_auth.users WHERE email = '…'`); in dev mode, requests from the same machine without logging in.
- **Its settings are the project's:** it reads the `unobase.yaml` that `UB_CONFIG_FILE` names (`unobase admin` gives it the project's), `UB_` variables winning; without one, only its variables. Its port: `UB_ADMIN_BACKEND_PORT`, else the one of the project's block ending in 08.
- **On a server:** run `unobase-admin-backend` with `UB_CONFIG_FILE` (the project's file), `UB_ENV` and the secrets its environment names.

Needs Node 26 or later. Documentation: [the admin](https://github.com/klagrida/unobase/blob/main/docs/admin.md).
