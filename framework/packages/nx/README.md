# @unobase/nx

The Nx plugin of [Unobase](https://github.com/gridatek/unobase): each project's `unobase/` folder (the folder with its `unobase.yaml`) is an Nx project, `<project>-unobase`, whose targets are the `unobase` commands: `up`, `down`, `migrate`, `db-reset`, `config`, `backend-config`; `build`, cached, when the backend has a `config-dir`; `types` and `types-check` when `unobase.yaml` says where the types go (`types.out`); `frontend-config` when it sets a frontend's `config-dir`. No `project.json` to write: Nx infers them.

```bash
npx nx add @unobase/nx                         # installs it, registers it in nx.json, adds @unobase/cli if missing
npx nx g @unobase/nx:project packages/my-app/unobase   # from the root: makes the folder, runs unobase init in it
npx nx run my-app-unobase:up
```

Needs Nx 24.2.1 or later and `@unobase/cli`. Documentation: [Nx](https://github.com/gridatek/unobase/blob/main/docs/get-started/cli.md#nx).
