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
- **Reading is open to everyone, writing is for authors,** and an author changes only their own posts. `api/index.ts` lists the routes
  for visitors, `api/posts.ts` asks for the role `author`, and so do the table's policies (`unobase/db/migrations`).
- **Anyone makes an account, to read. An admin makes the team's,** at `/team`: authors, who write, and other admins. They get an email
  with a link to choose their password. Accounts, logins and new passwords are Better Auth's.
- **The server knows who is logged in:** it calls the API with the visitor's cookies, so "Hello Ada" is in the page it sends
  (`app/main.server.ts`).
- **Types are shared directly:** the pages import `Post` from `api/posts.ts`.

## Run it

```bash
npx nx dev blog     # the services in Docker, the migrations, then the server, which reloads at each change
```

The blog: http://localhost:10900. Its API: http://localhost:10900/api/posts.

Log in as `ada@blog.localhost`, password `correct-horse-battery`, to write, or as `grace@blog.localhost`, same
password, to add people at `/team`: they are this machine's only, as are the posts (`unobase/db/seeds/local`). The emails stay on
this machine too: http://localhost:10905.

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

**On your domain,** set `frontend.url` and `backend.url` in `unobase/unobase.yaml`: Angular refuses to render for another address.

**To send its emails,** the link to choose a password, write your mail server in `unobase/unobase.yaml` (`email`): without one, none is sent.

**The first admin is you:** make your account on the blog, then give it the role, in its database. The others, you add at `/team`.

```sql
SELECT ub.grant_role(id, 'admin') FROM ub.users WHERE email = 'you@example.com';
SELECT ub.grant_role(id, 'author') FROM ub.users WHERE email = 'you@example.com'; -- to write too
```

Its browser tests, with the server running:

```bash
npx nx run blog-e2e:e2e
```
