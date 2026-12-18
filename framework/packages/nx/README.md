# @unobase/nx

The Nx plugin of [Unobase](https://github.com/gridatek/unobase): each project's `unobase/` folder (the folder with its `unobase.yaml`) is an Nx project, `<project>-unobase`, whose targets are the `unobase` commands: `up`, `down`, `migrate`, `db-reset`, `admin`, `config`, `backend-config`; `types` and `types-check` when `unobase.yaml` sets their files and name; `frontend-config`, `admin-backend-config` and `admin-frontend-config` when it sets their `config-dir`. No `project.json` to write: Nx infers them.

```bash
npx nx add @unobase/nx                         # installs it, registers it in nx.json, adds @unobase/cli if missing
npx nx g @unobase/nx:project packages/my-app/unobase   # from the root: makes the folder, runs unobase init in it
npx nx run my-app-unobase:up
```

Needs Nx 24.1 or later and `@unobase/cli`. Documentation: [Nx](https://github.com/gridatek/unobase/blob/main/docs/get-started/cli.md#nx).
