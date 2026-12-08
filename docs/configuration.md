# Configuration: Ports & Environment Variables

> Status: built for the demo (project 1). Giving each new project its number and port block comes with the `unobase` CLI ([architecture.md](architecture.md#later)).

See also: [architecture.md](architecture.md) · [development-and-testing.md](development-and-testing.md)

A monorepo can contain **many projects**, and a developer may run several at the same time. Two things must not clash between projects: **ports** and **Docker names**.

## Ports

Each project gets a **project number** (1, 2, 3…) when it is created, and its own **block of ports** derived from it:

```text
base = 10000 + project number × 100
```

| Service | Port | Project 1 | Project 2 |
|---|---|---|---|
| `frontend` | base + 0 | 10100 | 10200 |
| `backend` | base + 1 | 10101 | 10201 |
| PostgreSQL | base + 2 | 10102 | 10202 |
| RustFS (S3 API) | base + 3 | 10103 | 10203 |
| RustFS (console) | base + 4 | 10104 | 10204 |
| Mailpit web ([email](email.md)) | base + 5 | 10105 | 10205 |
| Mailpit SMTP | base + 6 | 10106 | 10206 |
| Keycloak ([social login](social-login.md#the-demo), demo only) | base + 7 | 10107 | 10207 |
| The framework's admin backend ([admin](admin.md)) | base + 8 | 10108 | 10208 |

- **Predictable:** project 2's backend is always on `10201`.
- **No clashes:** all projects can run at the same time.
- **Only host ports change.** Inside Docker, services keep their standard ports (e.g. PostgreSQL stays on `5432` inside its container).

## Docker names

Docker Compose names containers, networks and volumes after the project: the `unobase` command runs it with the project's name (`UB_PROJECT_NAME`, else its folder's), so two projects never share containers or a **database volume**.

## Environment variables

- **A backend reads only its environment.** It knows no file and no folder: deployed, it may have neither (an image, a
  serverless platform). Each place gives it its settings its own way, and environment variables always win:

  | Where | Who gives it the settings |
  |---|---|
  | `unobase dev`, `unobase admin` | The CLI: the project's `unobase/.env` (else `.env.example`) |
  | `nx run <project>-backend:serve` | Node: `node --env-file=../unobase/.env` |
  | Docker Compose (`unobase up --full`) | The framework's `compose.yaml`: `env_file:`, the project's `.env` |
  | A server, a platform | Its own way: `docker run --env-file`, systemd's `EnvironmentFile=`, the platform's secrets |

  In its code, `createBackend({ defaults })` only says where its own files are (`UB_DB_LOCATION`, `UB_OPENAPI_FILE`).
  A required setting that is missing stops it at startup, naming the variable.
- **One `.env` file per project**, in its `unobase/` folder. The `unobase` command gives it to Docker Compose (else `.env.example`).
- **In Docker, the backend gets every setting of `.env`** (`env_file:` in the framework's `compose.yaml`): one you add there works in full Docker mode too. The service's `environment:` wins for what differs inside Docker: the other services' addresses (`postgres:5432`, `mailpit:1025`, `rustfs:9000`), the image's port (8080) and paths. The owner account's settings are blanked there: the backend never has them.
- **`.env.example` is committed** to Git: every variable, with safe local defaults.
- **`.env` is gitignored**: secrets never go into Git.
- **The project generator writes the first `.env`**, including the project's port block.
- **Same variable names in every environment.** Locally, values come from `.env`; in CI and production they come from GitHub secrets or the server. The application code never changes.

```text
<project>/
├── unobase/
│   ├── db/
│   ├── compose.yaml    (optional: its own services)
│   ├── .env.example    (committed)
│   └── .env            (gitignored)
├── frontend/
└── backend/
```

### Variables

| Variable | Purpose | `demo` (project 1) |
|---|---|---|
| `UB_PROJECT_NAME` | Project name | `demo` |
| `UB_FRONTEND_PORT` / `UB_BACKEND_PORT` / `UB_DB_PORT` | Host ports (port block) | `10100` / `10101` / `10102` |
| `UB_DB_NAME` | Database name | `demo` |
| `UB_DB_MIGRATION_USER` / `UB_DB_MIGRATION_PASSWORD` | Migration account, the owner of the tables — used only by the migrate step (`migrate` service, CI), never given to the app | `demo_owner` |
| `UB_DB_APP_USER` / `UB_DB_APP_PASSWORD` | Application account — used by `backend`; created and updated by the `beforeMigrate.sql` callback | `demo_app` |
| `UB_DB_HOST` | The database server the backend connects to, on port `UB_DB_PORT` (`5432` by default; Compose sets both for the backend's container) | `localhost` (`postgres` in Compose) |
| `PGSSLMODE` | TLS to the database, read by the driver (postgres.js): `verify-full` encrypts and checks the server's certificate, `require` only encrypts. Unset: no TLS. Hosted databases need it ([the guide](guides/hosted-postgres.md#3-the-backends-settings)) | unset |
| `UB_DEV_MODE` | Dev mode: `true` or `false` (default `false`). See [Dev mode and environment](#dev-mode-and-environment) | `true` with Nx serve, `false` in Docker |
| `UB_ENV` | Environment — which deployment: `local`, `staging`, `production` or [the project's own](#dev-mode-and-environment); selects `unobase/db/seeds/<env>` | `local` |
| `UB_STORAGE_TYPE` | `local` or `s3` | `local` |
| `UB_STORAGE_MAX_FILE_SIZE_MB` | The largest file accepted, from 1 to 1024 MB ([storage.md](storage.md#limits)) | `10` |
| `UB_STORAGE_ALLOWED_TYPES` | The content types accepted, comma-separated, `type/subtype` or `type/*` (e.g. `image/*,application/pdf`). Empty: any | empty |
| `UB_S3_PUBLIC_BUCKET` | Public files, read by browsers straight from the storage ([storage.md](storage.md#setting-up-the-public-bucket)) | `<UB_S3_BUCKET>-public` |
| `UB_S3_PORT` / `UB_S3_CONSOLE_PORT` | Host ports of RustFS (S3 API / web console) | `10103` / `10104` |
| `UB_S3_ENDPOINT`, `UB_S3_REGION`, `UB_S3_BUCKET`, `UB_S3_ACCESS_KEY`, `UB_S3_SECRET_KEY` | S3-compatible storage, when `UB_STORAGE_TYPE=s3` | bucket `demo` |
| `UB_S3_CREATE_BUCKET` | Create the bucket on first use (development, CI) | `true` in Compose |
| `UB_AUTH_COOKIE_SECURE` | Session cookie only over HTTPS. Unset: `false` in dev mode, `true` otherwise | `false` (local stack is plain HTTP) |
| `UB_APP_URL` | **Required.** The frontend's URL, without a trailing slash, for the links in emails (`/verify-email`, `/reset-password`, [authentication.md](authentication.md#email-verification-and-password-reset)) | `http://localhost:10100` |
| `UB_AUTH_SECRET` | Signs the session cookie ([better-auth.md](better-auth.md)). Required, at least 32 characters; set your own outside `local` (`openssl rand -base64 32`). Changing it logs everyone out | `demo_local_auth_secret_not_for_production` |
| `UB_AUTH_REQUIRE_VERIFIED_EMAIL` | `true`: no session before the email address is confirmed (signup gives no token, login answers 403). Default `false` | `false` |
| `UB_OPENAPI_FILE` | The backend's spec, its custom endpoints ([openapi.md](openapi.md#custom-endpoints-the-projects-own-spec)) | `openapi.yaml` next to the backend's `src/` (the generated `main.ts`'s default, in Docker too) |
| `UB_CORS_ORIGINS` | Frontends on another origin allowed to call the backend with the session cookie, comma-separated `scheme://host[:port]` ([deployment.md](deployment.md#b-the-api-on-its-own-origin)). Empty: none | empty (same origin) |
| `UB_BACKEND_URL` | The backend's public URL. Backend: where login providers send users back ([social-login.md](social-login.md#providers)); empty: `UB_APP_URL`. Frontend image: written to its `config.json` when the container starts ([deployment.md](deployment.md#the-frontend)); empty: same origin | empty |
| `UB_AUTH_PASSWORD_LOGIN` | `false`: no email and password login (the password endpoints answer 404); needs a login provider or email login. Default `true` | `true` |
| `UB_AUTH_EMAIL_LOGIN` | `true`: login with a code sent by email ([passwordless.md](passwordless.md#email-link-or-code)). Default `false` | `true` |
| `UB_AUTH_EMAIL_LOGIN_SIGNUP` | `false`: an email login for an unknown address sends nothing. Default `true` (it creates the account) | `true` |
| `UB_AUTH_PASSKEYS` | `true`: passkeys ([passwordless.md](passwordless.md#passkeys)). Default `false` | `true` |
| `UB_AUTH_PASSKEY_RP_ID` | The domain passkeys belong to: the host of `UB_APP_URL` (default) or a parent domain. **Changing it later makes every passkey useless** | (empty) |
| `UB_AUTH_PASSKEY_RP_NAME` | The app's name the device shows. Default: the RP ID | (empty) |
| `UB_AUTH_TWO_FACTOR` | `true`: two-factor authentication, codes from an authenticator app ([two-factor.md](two-factor.md)). Default `false` | `true` |
| `UB_AUTH_TWO_FACTOR_REQUIRED_ROLES` | Roles that must use two-factor, comma-separated (e.g. `admin`): their sessions without a second step get `403 two_factor_required`. Needs `UB_AUTH_TWO_FACTOR=true` | (empty) |
| `UB_AUTH_TWO_FACTOR_ISSUER` | The name the authenticator app shows. Default: the host of `UB_APP_URL` | (empty) |
| `UB_AUTH_MODE` | `external`: a login server (Keycloak) has the accounts, and the backend accepts its access tokens ([external-auth.md](external-auth.md)); the settings above are then ignored. Default `default` | (unset: `default`) |
| `UB_AUTH_ISSUER` | External mode: where the backend reads the login server's discovery document, e.g. `https://login.example.com/realms/company` | (empty) |
| `UB_AUTH_AUDIENCE` | External mode: the tokens must be made for this API (`aud`) | (empty) |
| `UB_AUTH_CLIENT_ID` | External mode: the frontend's public client at the login server (given by `GET /auth/config`) | (empty) |
| `UB_AUTH_SCOPE` | External mode: what the frontend asks the login server for. `openid email profile offline_access` with a Unobase login server (refresh tokens) | `openid email profile` |
| `UB_AUTH_LOGIN_SERVER` | `true`: this app is the company's login server too, signing tokens for the apps registered with `ub_auth.register_client` ([login-server.md](login-server.md)). Default mode only | `false` |
| `UB_AUTH_RATE_LIMIT` | `false` turns off Better Auth's limits per address (login attempts, and on a login server 30 logins from apps a minute). For end-to-end tests whose browsers all share one address; never in production (the backend warns outside `local`). See [limits.md](limits.md) | `true` |
| `UB_AUTH_ROLES_CLAIM` | External mode: where the token has the roles, e.g. `realm_access.roles`. Empty: no roles | (empty) |
| `UB_AUTH_GOOGLE_*`, `_MICROSOFT_*`, `_APPLE_*`, `_GITHUB_*`, `_FACEBOOK_*`, `_OIDC_*` | Login providers, each on when its settings are set ([social-login.md](social-login.md#providers)) | unset |
| `UB_STORAGE_URL` | Frontend image only: where browsers read public files, e.g. the public bucket or a CDN, written to `config.json` as `storageUrl` ([storage.md](storage.md#example-a-profile-picture)). Empty: from the backend | empty |
| `UB_REALTIME_RETENTION_HOURS` | How long realtime events are kept for clients to resume ([realtime.md](realtime.md)) | `24` |
| `UB_JOBS_CONCURRENCY` | Background jobs one instance runs at the same time; `0`: none, and no schedules ([jobs.md](jobs.md)) | `2` |
| `UB_JOBS_RETENTION_DAYS` | Done and failed jobs are deleted after this many days ([jobs.md](jobs.md)) | `7` |
| `UB_SMTP_HOST`, `UB_SMTP_PORT`, `UB_SMTP_USERNAME`, `UB_SMTP_PASSWORD`, `UB_SMTP_SECURITY` | The mail server ([email.md](email.md#the-mail-server)). No host: emails go to the log | Mailpit: `localhost`, `10106`, security `none` |
| `UB_EMAIL_FROM` | The sender of emails; required with an SMTP server | `Unobase Demo <no-reply@demo.localhost>` |
| `UB_MAIL_PORT` | Host port of Mailpit's web page (the SMTP port is `UB_SMTP_PORT`) | `10105` |

See `projects/demo/unobase/.env.example` for a complete example.

## Dev mode and environment

Two separate settings, because they answer different questions:

| Setting | Question | Values |
|---|---|---|
| **Dev mode** (`UB_DEV_MODE`) | Is a developer running this on their machine, with the dev tools? | `true`, `false` (default) |
| **Environment** (`UB_ENV`) | Which deployment, with which data? | `local`, `staging`, `production`, or the project's own |

There is no "dev" environment, by design: dev mode is a switch, not a place. The local environment runs with dev mode on or off, which is why they're separate:

| How it runs | Dev mode | Environment |
|---|---|---|
| `nx run demo-backend:serve`, `unobase dev` | on (set by the serve target, the CLI) | `local` |
| Full Docker mode, CI and E2E (the production images) | off (set in the image) | `local` |
| Staging server | off | `staging` |
| Production server | off | `production` |

**Dev mode** changes behavior:

| | On | Off (default) |
|---|---|---|
| Exposed functions | Re-checked at most once a second: after `migrate`, new and changed functions are picked up without a restart | Read once at startup: a deploy restarts the backend |
| Session cookie (`UB_AUTH_COOKIE_SECURE` unset) | Not `Secure` (plain HTTP) | `Secure` (HTTPS only) |
| Unexpected errors (500) | The message is the real error, to help debugging | `Internal error`: no internals sent to the client |
| API documentation (`/openapi.json`, `/docs`) | Served ([openapi.md](openapi.md)) | 404 |
| Admin API (`/admin/...`, for the admin frontend) | Served, from this machine only ([admin.md](admin.md)) | 404 |

Off is the default, so a server that forgets the variable is safe. Only the dev tools (the Nx serve targets) turn it on.

**Environment** selects data and configuration: the `unobase/db/seeds/<env>` folder applied by the migrate step, and the values in each deployment's variables (database, storage, secrets).

**Your own environments.** `local`, `staging` and `production` are the usual ones, made by `unobase create`. A project may add others (`qa`, `demo`, `preprod`…): any name of lowercase letters, digits and dashes, with a `unobase/db/seeds/<name>` folder.

- **The folder must exist**, even if empty (keep a `.gitkeep` in it: Git drops empty folders, and the Docker image copies `unobase/db/`). Without it, the backend stops: a typo can't silently skip the seeds. `unobase new seed <name> --env qa` makes the folder.
- **Behaves like staging and production:** only `local` loosens anything (plain `http:` redirect URIs on `localhost`, no warning without SMTP or with `UB_AUTH_RATE_LIMIT=false`).

Both settings are **decided by `UB_ENV` and `UB_DEV_MODE`**, set where the backend runs (the Nx serve targets, the Docker images, the servers). The backend reads only environment variables.

### Deployment-specific code

There are no profiles: a project branches on `config.environment` and `config.devMode`.

## The frontend

The frontend reads the backend's URL, and where public files are, **at startup** from `config.json` (`UB_BACKEND_URL`, `UB_STORAGE_URL` in its Docker image), so one build serves every environment. See [deployment.md](deployment.md#the-frontend).
