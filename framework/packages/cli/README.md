# @unobase/cli

The `unobase` command: a [Unobase](https://github.com/klagrida/unobase) project's `unobase/` folder (its settings and its SQL), its database and services, its migrations. Your backend and frontend are yours, in your stack: the backend uses `@unobase/core` and the pieces it needs ([docs/backend.md](https://github.com/klagrida/unobase/blob/main/docs/backend.md)).

```bash
npm install -D @unobase/cli        # in your repository
npx unobase init                   # unobase/: unobase.yaml, unobase-local.yaml (free ports), db/ (your SQL)
npx unobase up                     # PostgreSQL, storage and Mailpit in Docker, then the migrations
npx unobase new migration create_invoices
npx unobase new function list_invoices
npx unobase migrate
```

Needs Node 26 or later, and Docker. All the commands: [docs/cli.md](https://github.com/klagrida/unobase/blob/main/docs/cli.md).
