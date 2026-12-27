# blog

A small blog on Unobase whose pages and API are **one Node.js app**: one server, one address, one command. An example
project, in Angular, rendered on the server (SSR).

```
server.ts   the only server: /api goes to the API, the rest to the pages
api/        the backend: Hono with Unobase
app/        the frontend: Angular
unobase/    the SQL and the settings
```

- **The server sends the whole page,** with its title and a 404 for a post there is none of. The browser then takes over, without
  asking the API again for what the page already has.
- **The pages are open to everyone:** Unobase is on the API's app only (`api/index.ts`), and the pages are beside it.
- **Types are shared directly:** the pages import `Post` from `api/posts.ts`.

## Run it

```bash
npx nx dev blog     # the services in Docker, the migrations, then the server, which reloads at each change
```

The blog: http://localhost:10900. Its API: http://localhost:10900/api/posts.

## Deploy it

The build is **one folder**, `dist/projects/blog`: the pages, the API and the packages they use. With its `config.yaml`, it needs only
Node.js and the database: [how to deploy it](../../docs/deploy/README.md#one-folder-the-pages-and-the-api-together).

To try it on this machine, once its services run (`npx unobase up`) and its settings are written (`npx unobase backend-config`,
both in `unobase/`):

```bash
npx nx build blog
cp projects/blog/api/config.yaml dist/projects/blog/
node dist/projects/blog/server/server.mjs
```

- **On your domain,** set `frontend.url` and `backend.url` in `unobase/unobase.yaml`: Angular refuses to render for another address.
- The posts here are this machine's: `unobase/db/seeds/local`.

Its browser tests, with the server running:

```bash
npx nx run blog-e2e:e2e
```
