# blog-react

The [blog](../blog) again, in React: its pages and its API are **one Node.js app**, with one server, one address and one
command. An example project, rendered on the server (SSR) by React Router.

```
server.ts   the only server: /api goes to the API, the rest to the pages
api/        the backend: Hono with Unobase
app/        the frontend: React
unobase/    the SQL and the settings
```

- **A page's `loader` runs on the server** and calls the API in the same process, as whoever asks for the page
  (`app/call-api.server.ts`).
- **The server sends the whole page,** with its title and a 404 when there is none. The browser then takes over, and asks only for
  the next page's data.
- **The pages are open to everyone:** Unobase is on the API's app only (`api/index.ts`), and the pages are beside it.
- **Types are shared directly:** the pages import `Post` from `api/posts.ts`. Only types: what both run goes outside `api/`, whose
  addresses are the API's in development.

## Run it

```bash
npx nx dev blog-react     # the services in Docker, the migrations, then the server, which reloads at each change
```

The blog: http://localhost:11000. Its API: http://localhost:11000/api/posts.

## Deploy it

The build is **one folder**, `projects/blog-react/build`: the pages, the API and the packages they use. With its `config.yaml`, it needs only
Node.js and the database: [how to deploy it](../../docs/deploy/README.md#one-folder-the-pages-and-the-api-together).

To try it on this machine, once its services run (`npx unobase up`) and its settings are written (`npx unobase backend-config`,
both in `unobase/`):

```bash
npx nx build blog-react
cp projects/blog-react/api/config.yaml projects/blog-react/build/
node projects/blog-react/build/server/index.js
```

The posts here are this machine's: `unobase/db/seeds/local`.

Its browser tests, with the server running:

```bash
npx nx run blog-react-e2e:e2e
```
