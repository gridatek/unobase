# @unobase/cli

The `unobase` command: create a [Unobase](https://github.com/klagrida/unobase) project, run it, and grow it.

```bash
npx @unobase/cli create my-app     # db/ (the framework's SQL), a Node backend, compose.yaml, .env
cd my-app
npm install
npx unobase dev                    # PostgreSQL, storage and Mailpit in Docker, the migrations, the backend
npx unobase new migration create_invoices
npx unobase new function list_invoices
npx unobase migrate
```

Needs Node 26 or later, and Docker. All the commands: [docs/cli.md](https://github.com/klagrida/unobase/blob/main/docs/cli.md).
