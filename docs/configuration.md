# Configuration: Ports & Environment Variables

> Status: built. `unobase create` chooses each project's ports; they are written in its local environment, `unobase-local.yaml`.

See also: [architecture.md](architecture.md) · [development-and-testing.md](development-and-testing.md)

A monorepo can contain **many projects**, and a developer may run several at the same time. Two things must not clash between projects: **ports** and **Docker names**.

## Ports

**Every port is written** in the project's local environment, `unobase/unobase-local.yaml`: the frontend's (`app-url`), the backend's, the database's, the services'. Nothing is worked out from a number: change any of them there, and `unobase up` moves the services to it (a backend restarted runs on it).

```yaml
# unobase-local.yaml
app-url: http://localhost:10100       # the frontend
server:
  port: 10101
db:
  port: 10102
email:
  smtp:
    port: 10106                       # Mailpit
storage:
  s3:
    endpoint: http://localhost:10103  # RustFS
services:                             # this machine's other services: local only
  s3-console: 10104
  mailpit: 10105                      # its page, the emails
  keycloak: 10107                     # unobase compose --profile keycloak
  admin: 10108                        # unobase admin
```

**`unobase create` chooses them, once:** nine ports in a row from the first **free** block of 100: no other project of the repository uses one of them (inside this repository: after the highest), and none is in use on this machine. So the demo has 10100-10108, the next project 10200-10208. A project in its own repository can't see the developer's other projects, only what runs: start them first, or choose with `--ports <block>` (`unobase create my-app --ports 10700`).

- **No clashes:** in this repository, every command refuses a project with a port another one has.
- **Only host ports change.** Inside Docker, services keep their standard ports (e.g. PostgreSQL stays on `5432` inside its container).
- The frontend's own files (its dev server's port, its proxy) are the builder's to update.

## Docker names

Docker Compose names containers, networks and volumes after the project: the `unobase` command runs it with the project's name (`unobase.yaml`'s `project`), so two projects never share containers or a **database volume**.

## The project's configuration: `unobase.yaml`

Like Spring Boot's `application.yaml` and `application-<profile>.yaml`: **committed files, the only ones to edit**, in the project's Unobase folder (`unobase/` by default). **The code has no values of its own: it only reads them.** Every value the backend runs with is written in these files (or comes from a variable). Two things are kept apart:

- **The configuration**: lowercase keys, grouped by topic (`db.host`, `storage.s3.bucket`, `auth.passkeys.enabled`), written in the files.
- **Environment variables**: UPPERCASE, given at run time only, for what the file can't hold: a secret (`${NAME}` in the file), a change on one machine or for one run (`UB_STORAGE_TYPE=s3`), the platform's own.

**`unobase.yaml` is the app as it runs:** the project, then every setting. Each environment runs with them; what a deployment provides (its database's address, its secrets) is a `${NAME}`. **`unobase-local.yaml`** has what differs on this machine, on top: its ports, its services' made-up accounts, Mailpit, RustFS. That is what `unobase create` writes.

```text
unobase/
├── unobase.yaml         project: shop, then the app's settings, every environment's
├── unobase-local.yaml   this machine: what differs here
└── db/
```

```yaml
# yaml-language-server: $schema=../../../framework/packages/cli/config.schema.json
# unobase.yaml
project: shop

app-url: https://shop.company.com
backend-url: https://shop.company.com
server:
  port: ${PORT:8080}              # a default, in the file: the platform's PORT, else 8080
db:
  host: db.company.com
  port: 5432
  name: shop
  app-user: shop_app
  app-password: ${SHOP_DB_APP_PASSWORD}
  migration-user: shop_owner
  migration-password: ${SHOP_DB_MIGRATION_PASSWORD}
  ssl: require
  pool-size: 10
auth:
  mode: external
  external:
    issuer: https://accounts.company.com/auth
    audience: https://shop.company.com
    client-id: shop
    scope: openid email profile
# … storage, realtime, jobs
```

```yaml
# yaml-language-server: $schema=../../../framework/packages/cli/environment.schema.json
# unobase-local.yaml: on top of unobase.yaml
app-url: http://localhost:10300
backend-url: http://localhost:10300
server:
  port: 10301
db:
  host: localhost
  port: 10302
  app-password: shop_app_local      # this machine's only
  migration-password: shop_owner_local
  ssl: disable
auth:
  external:
    issuer: http://localhost:10201/auth
    audience: http://localhost:10301
# … Mailpit, RustFS, services
```

**Key by key:** an environment's file changes only the keys it writes; the others are `unobase.yaml`'s. A key written empty is unset there (`username:` under `email.smtp`: no SMTP login on this machine). A list is replaced whole.

**Other environments, if you want them:** `staging`, `production` or [your own](#dev-mode-and-environment) run with `unobase.yaml` alone, their `${NAME}` from their deployment. One that differs more than variables allow gets its own file, the same way as local's: `unobase-staging.yaml`. Or, to keep one file, an `environments.<name>` block in `unobase.yaml` does the same (`environments.local` instead of `unobase-local.yaml`); one environment in both places is refused.

**Required, or off.** The [table below](#every-setting) says when each setting is required: always (the database, the ports, the limits), or when its feature is on (`storage.s3.bucket` with `storage.type: s3`, `auth.passkeys.rp-id` with passkeys). Checked on what an environment gets, both files together: one missing stops the backend at startup, naming the key and the files; `unobase config --env <name>` checks an environment before a deployment does. A feature switch not written is off (`auth.passkeys.enabled`), an optional setting not written is not used (no `email.smtp.host`: emails go to the log). A default, when you want one, is the file's: `${PORT:8080}`.

| Key | What |
|---|---|
| `project` | The project's name: Docker Compose's (its containers and volumes). `unobase create` names the local database, accounts and bucket after it (`shop`, `shop_owner`, `shop_app`; dashes become underscores in PostgreSQL's names) |
| `backend` | The backend `unobase dev` runs: `backend` by default (`unobase new backend --dir` writes it) |
| `api-types` | `unobase api-types`: `out`, `name`, `endpoints` ([openapi.md](openapi.md)); the flags win |
| `app-url`, `db`, `auth`… | The app's settings ([Every setting](#every-setting)), every environment's |
| `environments.<name>` | What one environment changes, if not in its own file |

- **Checked wherever it is read:** an unknown key or a wrong value is refused, naming the file, the key and the problem. Editors check it as you type, with the schema of its first line (`config.schema.json`, and `environment.schema.json` for an environment's file, part of `@unobase/cli`; VS Code: the YAML extension), and complete every key with its description.
- **Every value is text, as written:** no YAML type guessing (`08` stays `08`, `no` stays `no`), then checked against the setting's type. A list is a YAML list (`allowed-types: [image/*, application/pdf]`), or a single value.
- **Never a secret in it:** it is committed. A secret is a `${NAME}` the deployment provides. Locally there is none to keep: the local passwords are made-up ones (`unobase create` writes them), for this machine's services only.
- **The names are Unobase's**, `unobase.yaml` and `unobase-<name>.yaml` (`.yml` works too, both at once is refused), so tools find a project by it (an Nx plugin, later). The folder's is yours: any name works, `db/` next to the files. Renamed later, the backend's `src/main.ts` has the path (`config:`; `unobase new backend` writes the current name).

### Environments

- **Every environment starts from `unobase.yaml`**, `local` too, with its own file's changes on top. Nothing else is added: a setting written nowhere is unset, so a forgotten one is an error, never a value from somewhere else.
- **`local`**, this machine: its ports ([Ports](#ports)), the made-up accounts of its services (the database's two, RustFS's keys), Mailpit as the mail server, a local `auth.secret`, in `unobase-local.yaml`. Docker Compose runs the services with them, the backend connects with them.
- **The others** (`staging`, `production`, [the project's own](#dev-mode-and-environment)): `unobase.yaml`'s settings, their `${NAME}` from the deployment, and their own file only if they need one.
- **The backend runs with the one `UB_ENV` names**, `local` when unset.
- **Environments and seeds go together:** each environment but `local` has its `db/seeds/<name>/` folder; an environment's file needs its folder, and a seeds folder (but `shared/` and `local/`) runs with `unobase.yaml`'s settings. `unobase new seed <name> --env qa` makes the folder.

### Variables: `${NAME}` and `UB_…`

**`${NAME}`, or `${NAME:default}`**, in any value takes an environment variable's value: secrets always come this way (`app-password: ${SHOP_DB_APP_PASSWORD}`), and anything else may (`bucket: ${SHOP_BUCKET:shop-files}`). The names are yours. One that is unset, without a default, stops the backend at startup, naming the key, the variable and the environment.

**`UB_` + the key** wins over the file, for one machine or one run: upper case, `.` and `-` become `_`. `storage.s3.bucket` is `UB_STORAGE_S3_BUCKET`, `auth.passkeys.rp-id` is `UB_AUTH_PASSKEYS_RP_ID`; a list is comma-separated. CI changes a run's settings this way (`UB_STORAGE_TYPE=s3 tools/start-backend.sh projects/demo`). With no file at all, the variables are the whole configuration.

### Who reads it

**The backend reads the file itself**, at startup: `createBackend({ config })` in its `src/main.ts` names it, and `UB_CONFIG_FILE` wins (an image with the file elsewhere). Then it takes the environment `UB_ENV` names, the `${…}` and `UB_` variables. A required setting that is missing stops it, naming the key and its variable.

| Where | How it gets the settings |
|---|---|
| `unobase dev`, `unobase admin`, `nx run <project>-backend:serve`, CI (`tools/start-backend.sh`) | The backend reads the file: `local`, in dev mode (but CI's) |
| Docker Compose (the services) | The command gives it the local values as variables |
| A server, a platform | The backend reads the file shipped with it, `UB_ENV` and the `${…}` from the platform ([deployment.md](deployment.md)) |

**`unobase config --env production`** shows an environment as the backend reads it, the variables its deployment provides at the end (`--format json` for a script). It refuses when something the backend or the migrations require is missing: the frontend's URL, the database and its two accounts, the auth secret (in external mode, the login server and the audience), the bucket with S3, the sender with an SMTP server. So a gap shows in a pull request, not at the first deploy. Without `--env`: `local`, with what this machine gets.

```text
<project>/
├── unobase/
│   ├── unobase.yaml        (committed: the project, the app's settings)
│   ├── unobase-local.yaml  (committed: what differs on this machine)
│   ├── compose.yaml    (optional: its own services)
│   └── db/
├── frontend/
└── backend/
```

### Every setting

The keys, their variables and defaults. Generated from the catalog in `@unobase/core` (`node tools/config-reference.ts`), like the editor's schema.

<!-- settings-table:start -->
| Key | Variable | Required | What |
|---|---|---|---|
| `app-url` | `UB_APP_URL` | Yes | The frontend's URL, e.g. https://app.example.com: the links in emails, passkeys. |
| `backend-url` | `UB_BACKEND_URL` | Yes | The API's public URL, where login providers send users back: app-url when the frontend forwards the API paths. |
| `cors-origins` | `UB_CORS_ORIGINS` |  | Frontends on another origin allowed to call the API with the session cookie. A list (comma-separated in the variable). |
| `server.port` | `UB_SERVER_PORT` | Yes | The backend's HTTP port. From 0 to 65535. |
| `db.host` | `UB_DB_HOST` | Yes | The database server's host. |
| `db.port` | `UB_DB_PORT` | Yes | The database server's port. From 0 to 65535. |
| `db.name` | `UB_DB_NAME` | Yes | The database. |
| `db.app-user` | `UB_DB_APP_USER` | Yes | The account the backend runs as (never the owner). |
| `db.app-password` | `UB_DB_APP_PASSWORD` | Yes | The backend's account's password: ${…}. |
| `db.migration-user` | `UB_DB_MIGRATION_USER` | Yes | The account migrations run as: the owner of the project's objects. |
| `db.migration-password` | `UB_DB_MIGRATION_PASSWORD` | Yes | The migrations' account's password: ${…}. |
| `db.ssl` | `UB_DB_SSL` | Yes | TLS to the database: disable, require (encrypted), verify-full (and the certificate checked). One of: `disable`, `require`, `verify-full`. |
| `db.pool-size` | `UB_DB_POOL_SIZE` | Yes | Connections the backend keeps open. From 1 to 1000. |
| `auth.mode` | `UB_AUTH_MODE` | Yes | default: the app has its accounts. external: a login server has them (auth.external). One of: `default`, `external`. |
| `auth.secret` | `UB_AUTH_SECRET` | When auth.mode is default | Signs the cookies and tokens, at least 32 characters: ${…}. |
| `auth.cookie-secure` | `UB_AUTH_COOKIE_SECURE` | When auth.mode is default | HTTPS-only session cookie: false on plain HTTP (this machine). |
| `auth.rate-limit` | `UB_AUTH_RATE_LIMIT` | When auth.mode is default | Limits per address on logins and signups. false: for tests only. |
| `auth.password-login` | `UB_AUTH_PASSWORD_LOGIN` | When auth.mode is default | Email and password login. |
| `auth.require-verified-email` | `UB_AUTH_REQUIRE_VERIFIED_EMAIL` |  | No session before the email address is confirmed. Not written: off. |
| `auth.email-login.enabled` | `UB_AUTH_EMAIL_LOGIN_ENABLED` |  | Login with a code sent by email (docs/passwordless.md). Not written: off. |
| `auth.email-login.signup` | `UB_AUTH_EMAIL_LOGIN_SIGNUP` | When auth.email-login.enabled is true | An email login for an unknown address creates the account. |
| `auth.passkeys.enabled` | `UB_AUTH_PASSKEYS_ENABLED` |  | Passkeys (docs/passwordless.md). Not written: off. |
| `auth.passkeys.rp-id` | `UB_AUTH_PASSKEYS_RP_ID` | When auth.passkeys.enabled is true | The domain passkeys belong to: app-url's host or a parent domain. |
| `auth.passkeys.rp-name` | `UB_AUTH_PASSKEYS_RP_NAME` | When auth.passkeys.enabled is true | The app's name devices show. |
| `auth.two-factor.enabled` | `UB_AUTH_TWO_FACTOR_ENABLED` |  | Two-factor authentication (docs/two-factor.md). Not written: off. |
| `auth.two-factor.issuer` | `UB_AUTH_TWO_FACTOR_ISSUER` | When auth.two-factor.enabled is true | The name authenticator apps show. |
| `auth.two-factor.required-roles` | `UB_AUTH_TWO_FACTOR_REQUIRED_ROLES` |  | Users with one of these roles must use two-factor authentication. A list (comma-separated in the variable). |
| `auth.login-server` | `UB_AUTH_LOGIN_SERVER` |  | This app is the company's login server too (docs/login-server.md). Not written: off. |
| `auth.external.issuer` | `UB_AUTH_EXTERNAL_ISSUER` | When auth.mode is external | The login server's issuer, where its discovery document is. |
| `auth.external.audience` | `UB_AUTH_EXTERNAL_AUDIENCE` | When auth.mode is external | The tokens must be made for this API. |
| `auth.external.client-id` | `UB_AUTH_EXTERNAL_CLIENT_ID` | When auth.mode is external | The frontend's public client at the login server. |
| `auth.external.roles-claim` | `UB_AUTH_EXTERNAL_ROLES_CLAIM` |  | external mode: where the token has the user's roles, e.g. realm_access.roles. Not written: no roles. |
| `auth.external.scope` | `UB_AUTH_EXTERNAL_SCOPE` | When auth.mode is external | What the frontend asks the login server for, e.g. openid email profile. |
| `auth.providers.google.client-id` | `UB_AUTH_PROVIDERS_GOOGLE_CLIENT_ID` |  | Login with Google: the OAuth client's id. |
| `auth.providers.google.client-secret` | `UB_AUTH_PROVIDERS_GOOGLE_CLIENT_SECRET` |  | Login with Google: the OAuth client's secret: ${…}. |
| `auth.providers.microsoft.client-id` | `UB_AUTH_PROVIDERS_MICROSOFT_CLIENT_ID` |  | Login with Microsoft: the OAuth client's id. |
| `auth.providers.microsoft.client-secret` | `UB_AUTH_PROVIDERS_MICROSOFT_CLIENT_SECRET` |  | Login with Microsoft: the OAuth client's secret: ${…}. |
| `auth.providers.github.client-id` | `UB_AUTH_PROVIDERS_GITHUB_CLIENT_ID` |  | Login with GitHub: the OAuth client's id. |
| `auth.providers.github.client-secret` | `UB_AUTH_PROVIDERS_GITHUB_CLIENT_SECRET` |  | Login with GitHub: the OAuth client's secret: ${…}. |
| `auth.providers.facebook.client-id` | `UB_AUTH_PROVIDERS_FACEBOOK_CLIENT_ID` |  | Login with Facebook: the OAuth client's id. |
| `auth.providers.facebook.client-secret` | `UB_AUTH_PROVIDERS_FACEBOOK_CLIENT_SECRET` |  | Login with Facebook: the OAuth client's secret: ${…}. |
| `auth.providers.microsoft.tenant` | `UB_AUTH_PROVIDERS_MICROSOFT_TENANT` | When auth.providers.microsoft.client-id is written | Login with Microsoft: common, consumers, organizations or a tenant id. |
| `auth.providers.apple.client-id` | `UB_AUTH_PROVIDERS_APPLE_CLIENT_ID` |  | Login with Apple: the Services ID. |
| `auth.providers.apple.team-id` | `UB_AUTH_PROVIDERS_APPLE_TEAM_ID` |  | Login with Apple: the team's id. |
| `auth.providers.apple.key-id` | `UB_AUTH_PROVIDERS_APPLE_KEY_ID` |  | Login with Apple: the key's id. |
| `auth.providers.apple.private-key` | `UB_AUTH_PROVIDERS_APPLE_PRIVATE_KEY` |  | Login with Apple: the key's .p8 file, as PEM: ${…}. |
| `auth.providers.oidc.issuer` | `UB_AUTH_PROVIDERS_OIDC_ISSUER` |  | Login with any OpenID Connect provider: its issuer. |
| `auth.providers.oidc.client-id` | `UB_AUTH_PROVIDERS_OIDC_CLIENT_ID` |  | OpenID Connect provider: the client's id. |
| `auth.providers.oidc.client-secret` | `UB_AUTH_PROVIDERS_OIDC_CLIENT_SECRET` |  | OpenID Connect provider: the client's secret: ${…}. |
| `auth.providers.oidc.name` | `UB_AUTH_PROVIDERS_OIDC_NAME` | When auth.providers.oidc.issuer is written | OpenID Connect provider: the login button's label. |
| `email.from` | `UB_EMAIL_FROM` | When email.smtp.host is written | The sender, e.g. My App &lt;no-reply@example.com&gt;. |
| `email.smtp.host` | `UB_EMAIL_SMTP_HOST` |  | The SMTP server. Not written: emails are written to the log instead. |
| `email.smtp.port` | `UB_EMAIL_SMTP_PORT` | When email.smtp.host is written | The SMTP server's port. From 0 to 65535. |
| `email.smtp.username` | `UB_EMAIL_SMTP_USERNAME` |  | The SMTP account. Not written: no login. |
| `email.smtp.password` | `UB_EMAIL_SMTP_PASSWORD` |  | The SMTP account's password: ${…}. |
| `email.smtp.security` | `UB_EMAIL_SMTP_SECURITY` | When email.smtp.host is written | starttls (port 587), tls (port 465) or none (e.g. Mailpit). One of: `starttls`, `tls`, `none`. |
| `storage.type` | `UB_STORAGE_TYPE` | Yes | Where files go: local (disk) or s3. One of: `local`, `s3`. |
| `storage.max-file-size-mb` | `UB_STORAGE_MAX_FILE_SIZE_MB` | Yes | The largest file accepted, in MB. From 1 to 1024. |
| `storage.allowed-types` | `UB_STORAGE_ALLOWED_TYPES` |  | The content types accepted, e.g. [image/*, application/pdf]. Not written: any. A list (comma-separated in the variable). |
| `storage.public-url` | `UB_STORAGE_PUBLIC_URL` |  | Where browsers read public files without the backend: the public bucket's URL, or a CDN's. For the frontend. |
| `storage.local.path` | `UB_STORAGE_LOCAL_PATH` | When storage.type is local | The folder of the files. |
| `storage.s3.endpoint` | `UB_STORAGE_S3_ENDPOINT` |  | s3: the service's URL. Not written: AWS S3. |
| `storage.s3.region` | `UB_STORAGE_S3_REGION` | When storage.type is s3 | The region, e.g. auto, us-east-1. |
| `storage.s3.bucket` | `UB_STORAGE_S3_BUCKET` | When storage.type is s3 | The bucket of private files. |
| `storage.s3.public-bucket` | `UB_STORAGE_S3_PUBLIC_BUCKET` | When storage.type is s3 | The bucket of public files. |
| `storage.s3.access-key` | `UB_STORAGE_S3_ACCESS_KEY` | When storage.type is s3 | The access key. |
| `storage.s3.secret-key` | `UB_STORAGE_S3_SECRET_KEY` | When storage.type is s3 | The secret key: ${…}. |
| `storage.s3.path-style` | `UB_STORAGE_S3_PATH_STYLE` | When storage.type is s3 | Bucket in the path (most S3 services), not in the host name. |
| `storage.s3.create-bucket` | `UB_STORAGE_S3_CREATE_BUCKET` |  | s3: create the buckets when they don't exist. Not written: off. |
| `realtime.retention-hours` | `UB_REALTIME_RETENTION_HOURS` | Yes | How long events are kept for clients to resume. From 1 to 8760. |
| `jobs.concurrency` | `UB_JOBS_CONCURRENCY` | Yes | Jobs this instance runs at once. 0: none, and no schedules. From 0 to 100. |
| `jobs.retention-days` | `UB_JOBS_RETENTION_DAYS` | Yes | Done and failed jobs are deleted after this many days. From 1 to 3650. |
| `services.s3-console` | `UB_SERVICES_S3_CONSOLE` |  | local only: the port of RustFS's console (S3), on this machine. From 1 to 65535. |
| `services.mailpit` | `UB_SERVICES_MAILPIT` |  | local only: the port of Mailpit's page, where this machine's emails are. From 1 to 65535. |
| `services.keycloak` | `UB_SERVICES_KEYCLOAK` |  | local only: the port of Keycloak (unobase compose --profile keycloak), on this machine. From 1 to 65535. |
| `services.admin` | `UB_SERVICES_ADMIN` |  | local only: the port of The admin backend and its page (unobase admin), on this machine. From 1 to 65535. |
<!-- settings-table:end -->

### Variables of the machine

Not settings, so not in the file: where and how this process runs.

| Variable | What |
|---|---|
| `UB_ENV` | The environment the backend runs with: `local` (default), `staging`, `production` or the project's own. Selects `db/seeds/<env>` too |
| `UB_DEV_MODE` | Dev mode: `true` or `false` (default). See [Dev mode and environment](#dev-mode-and-environment) |
| `UB_CONFIG_FILE` | The project's `unobase.yaml`, over the backend's `config` (its environments' files next to it) |
| `UB_DB_LOCATION` | The project's `db/` folder: next to the file by default |
| `UB_OPENAPI_FILE` | The backend's spec, its custom endpoints ([openapi.md](openapi.md#custom-endpoints-the-projects-own-spec)): `openapi.yaml` next to the backend's `src/` (the generated `main.ts`'s default) |
| `UB_S3_PORT` | RustFS's S3 port, which the `unobase` command gives Docker Compose: `storage.s3.endpoint`'s, in `local` |
| `UB_PROXY_URL` | `tools/serve-frontend.ts`: the backend it forwards the API paths to |

Each example's `unobase/` files (`projects/demo`, `projects/shop`…) show them in use; `unobase config` shows what its backend gets.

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
| CI and E2E (`tools/start-backend.sh`) | off (unset) | `local` |
| Staging server | off | `staging` |
| Production server | off | `production` |

**Dev mode** changes behavior:

| | On | Off (default) |
|---|---|---|
| Exposed functions | Re-checked at most once a second: after `migrate`, new and changed functions are picked up without a restart | Read once at startup: a deploy restarts the backend |
| Unexpected errors (500) | The message is the real error, to help debugging | `Internal error`: no internals sent to the client |
| API documentation (`/openapi.json`, `/docs`) | Served ([openapi.md](openapi.md)) | 404 |
| Admin API (`/admin/...`, for the admin frontend) | Served, from this machine only ([admin.md](admin.md)) | 404 |

Off when unset, so a server that forgets the variable is safe. Only the dev tools (the Nx serve targets) turn it on. The session cookie is not dev mode's: `auth.cookie-secure` says it, in each environment (`false` locally, on plain HTTP).

**Environment** selects data and configuration: the `unobase/db/seeds/<env>` folder applied by the migrate step, and its settings, `unobase.yaml`'s with its own `unobase-<env>.yaml` if it has one (database, storage, secrets as `${…}`).

**Your own environments.** `local`, `staging` and `production` are the usual ones, made by `unobase create`. A project may add others (`qa`, `demo`, `preprod`…): any name of lowercase letters, digits and dashes, with a `unobase/db/seeds/<name>` folder.

- **The folder must exist**, even if empty (keep a `.gitkeep` in it: Git drops empty folders). Without it, the backend stops: a typo can't silently skip the seeds. `unobase new seed <name> --env qa` makes the folder; the environment runs with `unobase.yaml`'s settings, and `unobase-qa.yaml` changes what differs, if anything.
- **Behaves like staging and production:** only `local` loosens anything (plain `http:` redirect URIs on `localhost`, no warning without SMTP or with `UB_AUTH_RATE_LIMIT=false`).

Both are **decided by `UB_ENV` and `UB_DEV_MODE`**, variables set where the backend runs (the Nx serve targets, CI, the servers): the same files serve every environment.

### Deployment-specific code

There are no profiles: a project branches on `config.environment` and `config.devMode`.

## The frontend

The frontend reads the backend's URL, and where public files are, **at startup** from `config.json` (`backendUrl`, `storageUrl`), so one build serves every environment. See [deployment.md](deployment.md#the-frontend).
