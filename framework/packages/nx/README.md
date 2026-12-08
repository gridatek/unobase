# @unobase/nx

The Nx plugin of [Unobase](https://github.com/klagrida/unobase): each project's `unobase/` folder (the folder with its `unobase.yaml`) is an Nx project, `<project>-unobase`, whose targets are the `unobase` commands: `up`, `down`, `migrate`, `db-reset`, `admin`, `config`, and `api-types` when `unobase.yaml` sets its file and names. No `project.json` to write: Nx infers them.

```bash
npx nx add @unobase/nx          # installs it and registers it in nx.json
npx unobase init                # in a project's folder: its unobase/
npx nx run my-app-unobase:up
```

Needs Nx 24.1 or later and `@unobase/cli`. Documentation: [Nx](https://github.com/klagrida/unobase/blob/main/docs/cli.md#nx).
