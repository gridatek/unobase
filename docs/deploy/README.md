# Deployment

> Status: Unobase has no deploy tooling, by design: a project is one Node.js app and a PostgreSQL database, or a static frontend, a backend and the database, and each goes where you like. The framework and the examples ship no Dockerfile: locally the apps run on the machine and only the services in Docker; an image for your backend is yours to write, from the [Oracle Cloud guide's](backend-oracle-cloud.md#3-the-image) for example. This page is what the framework gives for it: [one folder](#one-folder-the-pages-and-the-api-together) for one app, then the frontend's `config.json` and the API on the same origin or its own; the [guides](#guides) walk through one stack.

See also: [configuration.md](../get-started/configuration.md) · [client.md](../get-started/client.md) · [authentication.md](../auth/authentication.md) · [realtime.md](../features/realtime.md) · [migrations.md](../database/migrations.md#production-migrate-in-ci-then-deploy)

## One folder: the pages and the API together

The [quick start](../../README.md)'s app is one Node.js server, which renders the pages (SSR) and answers `/api`, as are `projects/blog` (Angular) and `projects/blog-react` (React). There is one thing to deploy, on one address:

```text
build/
  server/        what runs: the API, and the pages it renders
  client/        what the browser downloads (Angular: browser/)
  config.yaml    settings and email templates, including HTML
  translations/  a copy of your emails/translations folder, if present
```

```bash
npm run build
cd unobase
npx unobase build                             # translations/ in the build folder
npx unobase backend-config --env production   # config.yaml, there too
UB_ENV=production npx unobase migrate         # the database, before the new version starts
```

Copy the folder to the server, then start it with `UB_ENV=production` and the secrets as variables (`unobase config --env production` lists them, and those of `migrate`):

```bash
node server/index.js    # Angular: server/server.mjs
```

- **The server needs only Node.js:** no `npm install`, no source, no `unobase/` folder. The packages are in the build: Angular puts them there unless `externalDependencies` lists them, Vite with `noExternal: true` for the server (`vite.config.ts`). A package with a compiled part (`sharp`…) can't be: install that one on the server.
- **Where the generated files go** is the app's `config-dir`, the build's folder here. The server finds them one folder above its main script, whichever folder it starts in.
- **Uploaded files stay out of this folder,** which each deployment replaces: a bucket, or with `storage.type: local` an absolute `storage.local.path` (`/var/lib/blog/files`).

## Guides

The frontend and the backend apart, in one cheap stack, each piece on its own service:

```text
browser ──> https://app.example.com       Cloudflare Worker: the frontend's static files
            https://app.example.com/api   the same Worker ──> Cloudflare Tunnel ──> Oracle Cloud VM: the backend's image
                                                                                       ├──> hosted PostgreSQL (Neon, …)
                                                                                       ├──> Cloudflare R2: files (public ones at https://files.example.com)
                                                                                       └──> email provider over SMTP (Brevo, …)
```

| Guide | Covers |
|---|---|
| [Backups and recovery](backups.md) | Daily copies, restoring files and jobs, and a local backup before resetting |
| [A copy of production on your machine](copy-production.md) | `unobase pull`: its database without the personal data, what takes its place, an account that only reads, through SSH |
| [PostgreSQL on a hosted database](hosted-postgres.md) | What the database must offer, the two accounts, migrating from GitHub Actions, TLS, backups and restoring one |
| [The backend on an Oracle Cloud VM](backend-oracle-cloud.md) | The free Arm VM, HTTPS with a Cloudflare Tunnel, the Dockerfile, the settings, files on R2, building and restarting from GitHub Actions |
| [The frontend on Cloudflare](frontend-cloudflare.md) | Static assets on a Worker that forwards `/api` to the backend, `config.json`, the custom domain, deploying from GitHub Actions |
| [Files on Cloudflare R2](storage-r2.md) | The private and public buckets, the public bucket's domain, a key for the backend, `storage.public-url`, checking, what goes wrong |
| [What is slow and what fails](opentelemetry.md) | OpenTelemetry: installing it, starting the backend with it, what you see of the requests, the SQL functions and the jobs, three alerts, what is sent |
| [The mail server](email-provider.md) | A transactional email provider: the sending domain's DNS records (SPF, DKIM, DMARC), the SMTP login, checking delivery, what goes wrong |

One workflow on every push to `main`, in this order: **migrate the database → deploy the backend → deploy the frontend**. A failed step stops the next ones. The guides are a starting point: another host for any piece changes only that piece. They are written for the project of [frontend and backend apart](../get-started/frontend-and-backend-apart.md), which CI deploys as they say, with stand-ins for the hosts (`tools/deploy-guide.ts`).

**The backend needs its code, the project's Unobase folder and a few variables.** The app's settings are in `unobase/unobase.yaml` (and what an environment changes in its own file, `unobase-production.yaml`, if it has one), committed. The deploy workflow writes the backend's `config.yaml` from them before starting or building the backend, `npx unobase backend-config --env production` in the Unobase folder ([backend.md](../get-started/backend.md#its-settings-configyaml)). Run `npx unobase build` to include [`translations/`](../get-started/backend.md#its-emails-and-translations) beside it. The deployment gives only **`UB_ENV`** (`production`) and **the secrets the file names as `${…}`**: `unobase config --env production` lists them, the backend's and the migration's apart, after checking that nothing required is missing and that no address is still an example's ([configuration.md](../get-started/configuration.md#who-reads-it)). How you set them is up to you: a file with `docker run --env-file` or systemd's `EnvironmentFile=`, a platform's secrets… Unobase only reads the variables it starts with ([configuration.md](../get-started/configuration.md#variables-name)). No other variable changes a setting: a value that varies per deployment is a `${NAME}` in the file.

## The frontend

The frontend is static files (`nx build demo-frontend` → `dist/projects/demo/frontend/browser`): upload them to a CDN or a static host by hand, or from a GitHub Actions workflow.

**One build for every environment.** The build doesn't contain the backend's URL. The app reads it at startup from **`config.json`**, next to `index.html`:

```json
{ "app": "web", "backendUrl": "https://api.example.com", "storageUrl": "https://files.example.com", "defaultLocale": "en", "authClientId": "", "devMode": false }
```

- `app`: its name in `unobase.yaml`: with several frontends, the links in the emails its users ask for [open it](../features/email.md#a-different-email-for-each-app). Empty: the main one.
- `backendUrl` empty (`""`): the backend is on the page's own origin.
- `storageUrl` sets the base for `client.storage.publicUrl(path)`. If empty, the client uses the backend's public file route. The backend builds [profile picture URLs](../features/storage.md#example-a-profile-picture) using its own `storage.public-url` setting.
- `defaultLocale`: the project's `default-locale` ([translations.md](../features/translations.md)).
- `authClientId`: in [external mode](../auth/external-auth.md#the-client), this frontend's own client at the login server, when it isn't the backend's (its app's `auth-client-id`). Empty: the backend's, from `GET /api/auth/config`.
- `devMode`: Unobase's dev mode, for the app's own dev tools (a debug panel, details on errors). `unobase frontend-config` writes it from `UB_DEV_MODE`, as the backend reads it: the variable of the shell it runs in (`UB_DEV_MODE=true npx unobase frontend-config`), so set it there too. Not written: `false`.
- Each deployment writes its own file, so staging and production use the same build:

| How it's deployed | Who writes `config.json` |
|---|---|
| From the project's settings | `npx unobase frontend-config --env production` in its Unobase folder, before the build: from `unobase.yaml`'s backend's `url`, `storage.public-url`, its app's name and `auth-client-id`, in its `config-dir` ([cli.md](../get-started/cli.md#running-a-project)). One build for several environments: after it, in the build's folder ([client.md](../get-started/client.md#runtime-configuration-configjson)) |
| CDN or static host from GitHub Actions | A step after the build: `echo '{ "backendUrl": "https://api.example.com" }' > dist/.../config.json` |
| By hand | Edit the file after copying the build |

- **Not in Git:** the file in your working folder is your machine's (`localhost`). Each deployment writes its own ([client.md](../get-started/client.md#runtime-configuration-configjson)).
- **Not cached:** serve `config.json` with `Cache-Control: no-store`, so a change applies on the next page load.
- **In the app:** `loadConfig()` from `@unobase/client` reads it before the app starts (`projects/demo/frontend/src/main.ts`), then `createClient(config)`. A missing file means the defaults. See [client.md](../get-started/client.md#runtime-configuration-configjson).

## Where the API is: two ways

### A. Same origin, through the host (recommended)

The host serves the frontend and forwards `/api` to the backend: `https://app.example.com/api/...`. This is what the Angular dev server does locally (`proxy.conf.json`), and `tools/serve-frontend.ts` in CI.

- `backendUrl` stays empty, and the backend needs no CORS.
- The session cookie works as is (`SameSite=Lax`).
- **One path to forward: `/api`**, with everything under it. The framework's endpoints are all there, and your own routes too if you put them there, as the examples do. It includes a WebSocket, for realtime (`/api/realtime/socket`).

Most hosts can do it, for example:

| Host | How |
|---|---|
| Netlify | `_redirects`: `/api/*  https://api.example.com/api/:splat  200` |
| Vercel | `vercel.json`: `"rewrites": [{ "source": "/api/:path*", "destination": "https://api.example.com/api/:path*" }]` |
| CloudFront | A behavior for `/api/*` with the backend as origin, caching disabled, all headers, cookies and query strings forwarded |
| Cloudflare | A Worker sending `/api/*` to the backend ([the guide](frontend-cloudflare.md#1-the-worker)) |
| Your own nginx or Caddy | `proxy_pass` (nginx) or `reverse_proxy` (Caddy) for `/api/`, the path kept as it is, with the WebSocket upgrade |

Check that the host forwards cookies, doesn't cache API answers, and passes WebSockets on: without them, there is no realtime ([what it needs](../features/realtime.md#infrastructure)).

**Behind a proxy** (any of these, a load balancer, a tunnel), the backend sees the proxy's address, not the browser's. Name the header where the proxy puts the browser's, the backend's `client-address-header` (`cf-connecting-ip` behind Cloudflare), so that the limits per address count each browser apart ([login-server.md](../auth/login-server.md#limits-per-address)). Without it, all your users share one limit, and the backend warns at the first request a proxy passes on.

### B. The API on its own origin

The frontend calls the backend directly: `https://app.example.com` → `https://api.example.com`.

- **Frontend:** `config.json` gives the backend's URL.
- **Backend:** it allows the addresses of your [apps](../get-started/configuration.md#the-apps) by itself: nothing to write. Another frontend is one more app there.
- **Same site required for the cookie:** the session cookie is `SameSite=Lax`, so browsers send it with API calls only when the frontend and the API are on the **same site**: subdomains of one domain (`app.example.com` and `api.example.com`), or `localhost` with different ports. Fully different domains (`my-app.netlify.app` → `my-api.fly.dev`) can't use the cookie: use token mode there (`createClient({ auth: 'token' })`), where JavaScript holds the token.
- **The cookie counts from your app's pages only:** those at your [apps](../get-started/configuration.md#the-apps)' addresses, and at the address the request was sent to. Browsers send it from every subdomain of your domain; from another page (`blog.example.com`), the backend ignores it, on every endpoint, your routes and realtime included: the caller is a visitor. A Bearer token counts from anywhere.

What the backend answers (`cors.ts`):

| Request | Answer |
|---|---|
| From an allowed origin | `Access-Control-Allow-Origin: <origin>` and `Access-Control-Allow-Credentials: true`, on every response, errors included |
| Preflight (`OPTIONS` with `Access-Control-Request-Method`) from an allowed origin | `204`, with `Access-Control-Allow-Methods: GET, QUERY, POST, PUT, PATCH, DELETE`, `Access-Control-Allow-Headers: Accept, Authorization, Content-Type, Idempotency-Key, If-None-Match, If-Range, Range, Tus-Resumable, Unobase-App, Upload-Length, Upload-Metadata, Upload-Offset, X-Captcha-Response`, `Access-Control-Max-Age: 3600`. Answered before the login check. |
| Preflight from another origin | `403` `{"error":"forbidden","message":"Origin not allowed"}` |
| Anything else (same origin, other origins, no `Origin`) | Without CORS headers: the browser blocks other origins from reading the answer. From another origin, the session cookie is ignored |

## Replacing running copies

Keep the same database, authentication secret and public address across copies. Run `unobase migrate` once before starting the new version. Add columns or tables that the old code can operate without. Wait until the old version is out of service before removing anything it uses.

1. Start one replacement. Wait for its `GET /api/health` to return 200. This is a readiness check. A database outage can make all copies return 503, so using it to decide when to restart a process can restart the whole fleet.
2. Route new traffic to the healthy copies and remove the retiring one from the proxy. Allow time for the routing change to reach every proxy **before sending SIGTERM**. The Node example closes its listener immediately. A proxy still opening connections to it received 502 in the rolling deployment test.
3. Give active requests and jobs time to finish. [Docker Compose defaults to ten seconds](https://docs.docker.com/reference/compose-file/container-spec/#stop_grace_period) before sending `SIGKILL`, as long as the worker itself waits for jobs. Set a longer grace period, such as `stop_grace_period: 40s` in the [Oracle Cloud guide](backend-oracle-cloud.md). Repeat for the next copy. A forced kill can lose a response even if its write committed. Check the operation's outcome before retrying it.

The SDK reconnects and resumes saved messages within retention. Live-only messages can be missed while disconnected. A job that outlives its worker can run again after its lease expires. Make external effects safe to repeat. The [Docker test](https://github.com/gridatek/unobase/blob/main/tools/rollout/run.ts) exercises both shutdown paths, including shared sessions, login limits, jobs and mail.

## Under load

**How many connections to plan.** One backend opens, when it needs them, up to **2 × `db.pool-size` + 3**: its own pool, Better Auth's, one that listens for events and jobs, one for the health check, one that keeps the running jobs its own. With `pool-size: 10`, 23. While a deployment replaces the backend, the old one and the new one run together: count both. PostgreSQL keeps 3 for its administrator, and the migration takes a few. So, at most:

| Your database's `max_connections` | One backend | Two backends |
|---|---|---|
| 25 | `pool-size: 3` | Too few |
| 50 | `pool-size: 9` | `pool-size: 4` |
| 100 | `pool-size: 20` | `pool-size: 10` |

Count the temporary extra copy too. During a rolling replacement of two backends with `pool-size: 10`, three copies can use up to 69 connections in total. Leave room for administration, migrations and other clients.

A larger pool isn't faster by itself: most calls take a few milliseconds of a connection. It helps when calls are slow, and making them faster helps more. A backend is one Node process, so one processor core: for more calls than it can answer, run several. They share the work through the database.

**What a call gets when it can't be served:**

| | Answer |
|---|---|
| Every connection is held, and none is free for 10 seconds | `503` `unavailable`: "Too many calls at once: try again in a moment". It did nothing |
| The database doesn't answer, refuses, or restarts | `503` `unavailable`: "The database doesn't answer: try again in a moment". The backend connects again by itself, within about 2 seconds |
| A query takes more than the backend's `function-timeout-seconds` | `504` `timeout`. It was stopped, and changed nothing |

**The health check** (`GET /api/health`) says whether the database answers, on a connection of its own. A backend that is only busy stays `UP`: restarting it would make things worse.

**Many people logging in at once** wait for each other, not the rest of your app: a password takes about a tenth of a second of a processor, on purpose, and the backend checks three at a time. That is about 30 logins a second. For more on a larger machine, set Node's own variable `UV_THREADPOOL_SIZE` (4 by default) where the backend runs: one less than its value are checked at a time.

**What is slow, and what fails,** over time: [OpenTelemetry](opentelemetry.md), in the service you already use. And in the log, without anything to install:

**What the log says:**

| Line | What to do |
|---|---|
| `fn.report held a connection to the database for 6.2 s`, or `GET /api/report held…` | The slow calls, over 2 seconds. Make them faster (an index, fewer rows), or a [background job](../features/jobs.md) |
| `POST /api/rpc/hello waited 10 s for a connection`, or `jobs waited…` | Every connection was held: look for the slow calls above. The first that waited is named, a call or background work |
| `PostgreSQL at … has no connection left for this backend` | The database takes fewer than your backends ask for. The backend works with those it has: lower `db.pool-size`, or allow more |
| `cannot reach PostgreSQL at …`, `… refused the connection` | The database is down, or its settings changed |
| `POST /api/rpc/buy failed (request 6f1b2f3e9a04): PostgresError: …` | A bug, with its place in the SQL or the code, and its cause. The number is [the one the user saw](../get-started/backend.md#the-error-a-user-tells-you-about-requestid) |

The first four are said once a minute at most, each with how many times it happened since. A line names the call without its query (`?…`), which may hold private values.

## Tests

- **Under load:** `framework/packages/core/test/under-load.it.ts`.
- **Unit:** `framework/packages/core/test/cors.test.ts`, the addresses allowed included.
- **E2E (CI):** `tests/api/cors.spec.ts` checks an allowed origin: in the S3 job the frontend's, another than the backend's; in the local job another frontend's, added to the apps by the run. The **S3 job runs the frontend on its own origin** (`apps.api.url: http://localhost:10101`): the browser tests, including realtime, call the backend directly with CORS and the session cookie, and `tests/ui/demo.spec.ts` checks the app calls the configured backend. It also reads public files straight from RustFS (`storage.public-url: http://localhost:10103/demo-public`): the profile picture test checks the image loads from there. The local job keeps the same origin, through `tools/serve-frontend.ts`'s proxy, and reads public files from the backend.
