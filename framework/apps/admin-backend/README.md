# @unobase/admin-backend

The admin of a [Unobase](https://github.com/gridatek/unobase) project: the state the framework keeps in its database (users and their roles, background jobs, emails, schedules, files), at a glance, with the actions to fix what isn't fine. The admin backend, in Hono, with the auth and admin features, and the admin frontend at `/admin/`. The framework's app, the same for every project: run it, don't copy it.

In a project with its `unobase/` folder (`npx unobase init`), with its database up:

```bash
npx unobase admin     # in unobase/: dev mode, on the project's database: http://localhost:10108/admin/
```

- **Who gets in:** a user of the project with the `admin` role (`SELECT ub_auth.grant_role(id, 'admin') FROM ub_auth.users WHERE email = '…'`); in dev mode, in the `local` environment, requests from the same machine, not through a proxy, without logging in.
- **Its settings are the project's:** it reads the `config.yaml` its argument names, which `unobase backend-config --admin` writes from the project's `unobase.yaml` (`unobase admin` writes the local one, in `data/admin/`, and gives it). Its address: the project's `admin-backend` (`url`, `port`), locally a port ending in 08.
- **On a server:** write its file with `npx unobase backend-config --admin --env <name>` (in `admin-backend.config-dir`), then run `unobase-admin-backend <that config.yaml>` with `UB_ENV` and the secrets the file names as `${…}`.

Needs Node 26 or later. Documentation: [the admin](https://github.com/gridatek/unobase/blob/main/docs/features/admin.md).
