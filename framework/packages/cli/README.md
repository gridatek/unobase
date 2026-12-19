# @unobase/cli

The `unobase` command: a [Unobase](https://github.com/gridatek/unobase) project's `unobase/` folder (its settings and its SQL), its database and services, its migrations. Your backend and frontend are yours, in your stack: the backend uses `@unobase/core` and the features it needs ([docs/get-started/backend.md](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md)).

```bash
npm install -D @unobase/cli        # in your repository
mkdir unobase
cd unobase                         # the commands run in this folder, the one with unobase.yaml
npx unobase init                   # here: unobase.yaml, unobase-local.yaml (free ports), db/ (your SQL)
npx unobase up                     # PostgreSQL, storage and Mailpit in Docker, then the migrations
npx unobase new migration create_invoices
npx unobase new function list_invoices
npx unobase migrate
```

Needs Node 26 or later, and Docker. All the commands: [docs/get-started/cli.md](https://github.com/gridatek/unobase/blob/main/docs/get-started/cli.md).
