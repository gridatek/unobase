# Configuration: Ports & Environment Variables

> Status: built. `unobase init` chooses each project's ports; they are written in its local environment, `unobase-local.yaml`.

See also: [architecture.md](../contributing/architecture.md) · [development-and-testing.md](../contributing/development-and-testing.md)

A monorepo can contain **many projects**, and a developer may run several at the same time. Two things must not clash between projects: **ports** and **Docker names**.

## Ports

**Every port is written** in the project's local environment, `unobase/unobase-local.yaml`: your apps', the database's, the services'. Nothing is worked out from a number: change any of them there, and `unobase up` moves the services to it (a backend restarted runs on it).

```yaml
# unobase-local.yaml
apps:
  web:
    url: http://localhost:10100       # the frontend
  api:
    port: 10101                       # the backend
db:
  port: 10102
email:
  smtp:
    port: 10106                       # Mailpit's, services.mailpit-smtp
storage:
  s3:
    endpoint: http://localhost:10103  # RustFS
services:                             # this machine's other services: local only
  s3-console: 10104
  mailpit: 10105                      # its page, the emails
  mailpit-smtp: 10106                 # its SMTP server: Docker maps it, whatever email.smtp.port says
  keycloak: 10107                     # unobase compose --profile keycloak
```

**`unobase init` chooses them, once:** eight ports in a row from the first **free** block of 100: no other project of the repository uses one of them (inside this repository: after the highest; in a monorepo, with Nx, Turborepo or workspaces, else in the repository where `@unobase/cli` is installed: every other Unobase folder in it), and none is in use on this machine. So the demo has 10100-10107, the next project 10200-10207. A project in its own repository can't see the developer's other projects, only what runs: start them first, or choose the block with `--base-port <port>`, its first port, a multiple of 100 (`unobase init --base-port 10700`: 10700-10707).

- **No clashes:** `unobase up` starts nothing when one of its ports is in use: it says by whom, and which setting to change. A port that was just freed is waited for, 3 seconds at most. In this repository, every command refuses a project with a port another one has.
- **Only host ports change.** Inside Docker, services keep their standard ports (e.g. PostgreSQL stays on `5432` inside its container).
- The frontend's own files (its dev server's port, its proxy) are the builder's to update.

## Docker names

Docker Compose names containers, networks and volumes after the project: the `unobase` command runs it with the project's name (`unobase.yaml`'s `project`). Two projects never share containers or a **database volume**: `unobase up` writes the Unobase folder on the volume (its label `dev.unobase.folder`), and another folder with the same name is refused ([cli.md](cli.md#running-a-project)).

## The project's configuration: `unobase.yaml`

Like Spring Boot's `application.yaml` and `application-<profile>.yaml`: **committed files, the only ones to edit**, in the project's Unobase folder (`unobase/` by default). **The code has no values of its own: it only reads them.** Every value the backend runs with is written in these files. Two things are kept apart:

- **The configuration**: lowercase keys, grouped by topic (`db.host`, `storage.s3.bucket`, `auth.passkeys.enabled`), written in the files. Everywhere else, a setting is the same key: in messages, and in code (`createUnobase({ settings: { 'db.pool-size': '20' } })`, tests). Only the backend's own have a shorter one there, `port` for `apps.api.port`: [its file](backend.md#its-settings-configyaml) is of one app.
- **Environment variables**: UPPERCASE, given at run time only, for what the file can't hold: a secret or what the platform gives, as a `${NAME}` in the file (the names are yours); and the framework's two, `UB_ENV` and `UB_DEV_MODE` ([Variables of the machine](#variables-of-the-machine)).

**`unobase.yaml` is the app as it runs:** the project, then every setting. Each environment runs with them; what a deployment provides (its database's address, its secrets) is a `${NAME}`. **`unobase-local.yaml`** has what differs on this machine, on top: its ports, its services' made-up accounts, Mailpit, RustFS. That is what `unobase init` writes.

```text
unobase/
├── unobase.yaml         project: shop, then the app's settings, every environment's
├── unobase-local.yaml   this machine: what differs here
└── db/
```

```yaml
# yaml-language-server: $schema=../node_modules/@unobase/cli/config.schema.json
# unobase.yaml
project: shop
default-locale: en

apps:                             # your apps: next section
  web:
    type: fullstack
    url: https://shop.company.com
    port: ${PORT:3000}            # a default, in the file: the platform's PORT, else 3000
    max-body-size-kb: 1024
    function-timeout-seconds: 30
    config-dir: ../build
db:
  host: db.company.com
  port: 5432
  name: shop
  app-user: shop_app
  app-password: ${SHOP_DB_APP_PASSWORD}
  migration-user: shop_owner
  migration-password: ${SHOP_DB_MIGRATION_PASSWORD}
  ssl: verify-full
  pool-size: 10
auth:
  mode: external
  external:
    issuer: https://accounts.company.com/api/auth
    audience: https://shop.company.com
    client-id: shop
    scope: openid email profile
# … storage, realtime, jobs
```

```yaml
# yaml-language-server: $schema=../node_modules/@unobase/cli/environment.schema.json
# unobase-local.yaml: on top of unobase.yaml
apps:
  web:
    url: http://localhost:10300
    port: 10300
    config-dir: ..
db:
  host: localhost
  port: 10302
  app-password: shop_app_local      # this machine's only
  migration-password: shop_owner_local
  ssl: disable
auth:
  external:
    issuer: http://localhost:10201/api/auth
    audience: http://localhost:10300
# … Mailpit, RustFS, services
```

**Key by key:** an environment's file changes only the keys it writes; the others are `unobase.yaml`'s. A key written empty is unset there (`username:` under `email.smtp`: no SMTP login on this machine). A list is replaced whole.

**Other environments, if you want them:** `staging`, `production` or [your own](#dev-mode-and-environment) run with `unobase.yaml` alone, their `${NAME}` from their deployment. One that differs more than variables allow gets its own file, the same way as local's: `unobase-staging.yaml`. Or, to keep one file, an `environments.<name>` block in `unobase.yaml` does the same (`environments.local` instead of `unobase-local.yaml`); one environment in both places is refused.

**Required, or off.** The [table below](#every-setting) says when each setting is required: always (the database, the ports, the limits), or when its feature is on (`storage.s3.bucket` with `storage.type: s3`, `auth.passkeys.rp-id` with passkeys). Checked on what an environment gets, both files together: one missing stops the backend at startup, naming the key and the files; `unobase config --env <name>` checks an environment before a deployment does. A feature switch not written is off (`auth.passkeys.enabled`), an optional setting not written is not used (no `email.smtp.host`: no email is sent; on this machine, they go to the log). A default, when you want one, is the file's: `${PORT:3000}`.

| Key | What |
|---|---|
| `project` | The project's name: Docker Compose's (its containers and volumes). `unobase init` names the local database, accounts and bucket after it (`shop`, `shop_owner`, `shop_app`; dashes become underscores in PostgreSQL's names) |
| `types` | `unobase types`: `out`, a file or a list of files ([types.md](../database/types.md)); the flag `--out` wins |
| `pull` | `unobase pull`: `replace`, the SQL that takes each personal column's place in a copy of production on this machine, and `empty`, the tables left empty ([copy-production.md](../deploy/copy-production.md)) |
| `apps`, `db`, `auth`… | The app's settings ([Every setting](#every-setting)), every environment's |
| `environments.<name>` | What one environment changes, if not in its own file |

- **Checked wherever it is read:** an unknown key or a wrong value is refused, naming the file, the key and the problem. Editors check it as you type, with the schema of its first line (`config.schema.json`, and `environment.schema.json` for an environment's file, part of `@unobase/cli`; VS Code: the YAML extension), and complete every key with its description.
- **Every value is text, as written:** no YAML type guessing (`08` stays `08`, `no` stays `no`), then checked against the setting's type. A list is a YAML list (`allowed-types: [image/*, application/pdf]`), or a single value.
- **Never a secret in it:** it is committed. A secret is a `${NAME}` the deployment provides. Locally there is none to keep: the local passwords are made-up ones (`unobase init` writes them), for this machine's services only.
- **The names are Unobase's**, `unobase.yaml` and `unobase-<name>.yaml` (`.yml` works too, both at once is refused), so tools find a project by it (`@unobase/nx`, [cli.md](cli.md#nx)). The folder's is yours: the one you make and run `unobase init` in names it ([cli.md](cli.md#starting-a-project)), and any name works, `db/` next to the files. Renamed later, check the paths written from it (`config-dir`, `types`, `storage.local.path`).

### The apps

`apps` lists the apps of your project: what your users open, the backend, a dashboard for your admins. You choose their names, and each has a `type`:

| `type` | What it is |
|---|---|
| `fullstack` | One server for the pages and the API, as in the [quick start](../../README.md). `unobase init` writes this one |
| `backend` | The API's server, [apart](frontend-and-backend-apart.md) from the frontends |
| `frontend` | An app that calls the API: a website, a game, a dashboard |

One backend for a project, `backend` or `fullstack`, and as many frontends as you like:

```yaml
# unobase.yaml
apps:
  web:
    type: frontend
    url: https://shop.com
    main: true                          # the links in emails go here
    config-dir: ../frontend/public
  dashboard:
    type: frontend
    url: https://admin.shop.com
    config-dir: ../dashboard/public
  api:
    type: backend
    url: https://api.shop.com
    port: ${PORT:3000}
    max-body-size-kb: 1024
    function-timeout-seconds: 30
    config-dir: ../backend
```

- **A new app is a few lines here:** the backend allows its address by itself ([CORS](../deploy/README.md#b-the-api-on-its-own-origin)), and `unobase frontend-config` writes its `config.json` in its `config-dir`, with the others'. What its users may do is not decided here: your [policies](../database/database-structure.md#policies-your-choice-and-the-recommended-way) and the [roles](../features/admin.md) say it, whatever the app they use.
- **`main: true`** with several frontends, in one of them: the pages that logins and the links in emails go to (`/login`, `/reset-password`) are its own. What another app's users ask for goes back to it, as its `config.json` has its name: with [other emails](../features/email.md#a-different-email-for-each-app) if you choose some.
- **`url`** is what the browser shows. When the frontend's host forwards `/api`, the backend has the same one.
- **A phone app** has no address: nothing to list for it. It is given its backend's ([how](frontend-and-backend-apart.md#the-frontend)).
- **On this machine,** `unobase-local.yaml` has the addresses and the ports, app by app, under the same names.

### Environments

**One project can serve local development, staging and production.** Keep shared settings in `unobase.yaml` and override only what changes in `unobase-<name>.yaml`. For example, give staging its own database host and public URL while keeping the same authentication rules and upload limits.

```yaml
# unobase/unobase-staging.yaml
db:
  host: staging-db.example.com
apps:
  web:
    url: https://staging.example.com
```

The CLI defaults to `local`, which uses `unobase-local.yaml` for local ports, Docker services and Mailpit. From the `unobase/` folder, check the merged settings and see which environment variables the deployment needs.

```bash
npx unobase config --env staging
```

Generate the backend configuration with `npx unobase backend-config --env staging`. Set `UB_ENV=staging` when running migrations and starting the backend. Each deployment supplies its own secrets. The CLI uses the database you configure for each environment.

All environments use the same migrations. Put sample data for staging in `db/seeds/staging/`. Local development and staging each run the shared seeds followed by their own. **Production skips all seed files.**

For a [custom environment](#dev-mode-and-environment) like `qa`, create its required `db/seeds/qa/` folder with `npx unobase new seed sample_orders --env qa`. Add `unobase-qa.yaml` only if you need to override shared settings.

### Variables: `${NAME}`

**`${NAME}`, or `${NAME:default}`**, in any value takes an environment variable's value: secrets always come this way (`app-password: ${SHOP_DB_APP_PASSWORD}`), and anything else may (`bucket: ${SHOP_BUCKET:shop-files}`). The names are yours. One that is unset, without a default, stops the backend at startup, naming the key, the variable and the environment.

**No variable changes a setting by itself:** the files are the configuration, and a value comes from the environment only where the file says so. A setting that changes per machine or per run is a `${NAME:default}` in the file (`port: ${SHOP_PORT:10301}`), or a line in that machine's `unobase-local.yaml`: CI writes its runs' settings there (`node tools/set-local.ts projects/demo storage.type=s3`).

**How you set the variables is up to you.** Unobase reads those of the process it runs in, wherever they come from. It never opens a `.env` file itself. For example:

| Where | One way |
|---|---|
| Your machine | A file of any name, which Node reads: `node --env-file=backend/.env …`; or your shell |
| Docker | `docker run --env-file`, `env_file:` in Compose |
| A Linux service | `EnvironmentFile=` in systemd |
| A platform (Fly.io, Render…) | Its page or command for secrets and variables |
| GitHub Actions | `env:` of a step, from its secrets |
| A secret manager | Its command that starts yours with them |

**The backend needs them when it starts, not when it is built:** `unobase backend-config` copies the `${NAME}` as they are, so the image has no secret, and a new password is a new variable and a restart. `unobase migrate` needs its own where it runs, in the deploy job for example. `unobase config --env production` lists both.

### Who reads it

**The CLI reads the file; the backend reads its own**, `config.yaml`, which `unobase backend-config` writes from it: one environment's settings (`--env`, `local` by default), `${…}` kept, without `apps` nor the migrations' account ([backend.md](backend.md#its-settings-configyaml)). `mountUnobase` in its `src/main.ts` reads that file, one folder above (`backend/config.yaml`; `config` names another); at startup it takes `UB_ENV`, `UB_DEV_MODE` and the `${…}`. A required setting that is missing stops it, naming the key. Pointed at `unobase.yaml`, it stops and says to run `unobase backend-config`. The file includes [email templates](backend.md#its-emails-and-translations) and `unobase build` copies `translations/` beside it.

| Where | How it gets the settings |
|---|---|
| Your backend (`nx run <project>-backend:serve`, `nx dev`), CI (`tools/start-backend.sh`) | `unobase backend-config` writes `config.yaml` first, then the backend reads it: `local`, in dev mode (but CI's) |
| Docker Compose (the services) | The command gives it the local values as variables |
| A server, a platform | The deploy workflow writes `config.yaml` (`unobase backend-config --env production`), runs `unobase build` for `translations/`, and ships the outputs with the backend; `UB_ENV` and the `${…}` from the platform ([deployment.md](../deploy/README.md)) |

**`unobase config --env production`** shows an environment's settings, then the variables its backend starts with and those `unobase migrate` runs with (`--format json` for a script). It refuses when something the backend or the migrations require is missing: the frontend's URL, the database and its two accounts, the auth secret (in external mode, the login server and the audience), the bucket with S3, the sender with an SMTP server; or when an address is still an example's (`example.com`, as `unobase init` writes them). So a gap shows in a pull request, not at the first deploy. Without `--env`: `local`, with what this machine gets.

```text
<project>/
├── unobase/
│   ├── unobase.yaml        (committed: the project, the app's settings)
│   ├── unobase-local.yaml  (committed: what differs on this machine)
│   ├── compose.yaml    (optional: its own services)
│   ├── emails/         (optional: the emails' HTML)
│   │   └── translations/  (optional: app and email texts, one file per locale)
│   └── db/
├── frontend/
└── backend/
```

### Every setting

The keys, and when each is required. Generated from the catalog in `@unobase/core` (`node tools/config-reference.ts`), like the editor's schema.

<!-- settings-table:start -->
| Key | Required | What |
|---|---|---|
| `default-locale` |  | The whole app's locale when a user has none, e.g. en or fr-CA: of the emails, and in the frontend's config.json ([translations.md](../features/translations.md)). Required with an emails/translations/ folder. |
| `apps.<name>.type` | Yes | What the app is: frontend (pages), backend (the API) or fullstack (one server for both). A project has one backend, or one fullstack app, and as many frontends as it wants: its dashboard, a second site. You choose the names ([configuration.md](../get-started/configuration.md)). One of: `frontend`, `backend`, `fullstack`. |
| `apps.<name>.url` | Yes | Its public address, e.g. https://app.example.com. A frontend's: its pages may call the API with the session cookie, and passkeys work there. The backend's: where login providers send users back; the frontend's own when its host forwards /api. |
| `apps.<name>.main` |  | With several frontends: true in the one where the links in emails go, and the logins that have no other page to go back to. |
| `apps.<name>.config-dir` |  | Where the CLI writes the app's configuration, from unobase.yaml's folder: a frontend's config.json (unobase frontend-config), e.g. ../frontend/public; the config.yaml that the backend or the fullstack app reads (unobase backend-config), e.g. ../backend, or the build's folder. |
| `apps.<name>.auth-client-id` |  | External mode: a frontend's own client at the login server, when it isn't the backend's (auth.external.client-id). Its config.json has it, and the backend takes the back-channel logouts of its users. |
| `apps.<name>.port` | When its type is backend or fullstack | The backend's: the port it listens on, on its machine or in its container (url is its public address). From 0 to 65535. |
| `apps.<name>.max-body-size-kb` | When its type is backend or fullstack | The backend's: the largest request body accepted, in KB (1024 is 1 MB), on the framework's routes. Your own routes have your framework's limit; files, storage.max-file-size-mb. From 1 to 102400. |
| `apps.<name>.function-timeout-seconds` | When its type is backend or fullstack | The backend's: how long a query may run, in seconds: a SQL function called at /api/rpc, or one of db.transaction in your routes. Past it, PostgreSQL stops it, and it changed nothing (504). Longer work is a background job. From 1 to 3600. |
| `apps.<name>.client-address-header` |  | The backend's, behind a proxy: the header where it puts the browser's address (cf-connecting-ip, x-real-ip…), for the limits per address. Not written: the connection's; behind a proxy, all its visitors then share one limit. |
| `apps.<name>.emails.<email>` |  | With several frontends, the email that this one's users get in place of a built-in one: its name in email.custom ([email.md](../features/email.md)). For ub-verification, ub-password-reset, ub-email-login, ub-account-exists, ub-email-change. |
| `migrate.runner` |  | How unobase migrate runs Flyway, at the database of the environment UB_ENV names: download (its command line, downloaded once for this machine, no Docker) or docker (its image: Linux on arm64, which has no download). unobase migrate needs it. One of: `docker`, `download`. |
| `db.host` | Yes | The database server's host. |
| `db.port` | Yes | The database server's port. From 0 to 65535. |
| `db.name` | Yes | The database. |
| `db.app-user` | Yes | The account the backend runs as (never the owner). |
| `db.app-password` | Yes | The backend's account's password: ${…}. |
| `db.migration-user` | Yes | The account migrations run as: the owner of the project's objects. Not in the backend's settings. |
| `db.migration-password` | Yes | The migrations' account's password: ${…}. |
| `db.ssl` | Yes | TLS to the database: disable (this machine's), require (encrypted), verify-full (and the server's certificate checked, with Node's authorities and NODE_EXTRA_CA_CERTS's). One of: `disable`, `require`, `verify-full`. |
| `db.pool-size` | Yes | Connections of each of the backend's pools, opened when needed: its own and, with the auth feature, Better Auth's. Up to twice this many in all, and three: how many to plan is in [README.md](../deploy/README.md) (Under load). From 1 to 1000. |
| `auth.mode` | Yes | default: the app has its accounts. external: a login server has them (auth.external). One of: `default`, `external`. |
| `auth.secret` | When auth.mode is default | Signs the cookies and tokens, at least 32 characters: ${…}. |
| `auth.cookie-secure` | When auth.mode is default | HTTPS-only session cookie: false on plain HTTP (this machine). |
| `auth.rate-limit.enabled` | When auth.mode is default | Limits per address on logins, signups and the login server, the lock after 10 wrong passwords, and 5 emails of a kind an hour. false: on this machine and in tests only. |
| `auth.rate-limit.login` | When auth.rate-limit.enabled is true | Login attempts (password, email code, passkey, two-factor code) a minute per address, each way its own count, e.g. 10. From 1 to 100000. |
| `auth.rate-limit.signup` | When auth.rate-limit.enabled is true | Accounts made and emails asked (signup, email code, password reset, verification) a minute per address, e.g. 5. From 1 to 100000. |
| `auth.rate-limit.authorize` | When auth.rate-limit.enabled is true | Apps' logins (/api/auth/oauth2/authorize) a minute per address, e.g. 30. From 1 to 100000. |
| `auth.rate-limit.token` | When auth.rate-limit.enabled is true | Tokens made and refreshed (/api/auth/oauth2/token) a minute per address, e.g. 20. From 1 to 100000. |
| `auth.rate-limit.userinfo` | When auth.rate-limit.enabled is true | The user read by apps (/api/auth/oauth2/userinfo) a minute per address, e.g. 60. From 1 to 100000. |
| `auth.password-login` | When auth.mode is default | Email and password login. |
| `auth.require-verified-email` |  | No session before the email address is confirmed. Not written: off. |
| `auth.email-login.enabled` |  | Login with a code sent by email ([passwordless.md](../auth/passwordless.md)). Not written: off. |
| `auth.email-login.signup` | When auth.email-login.enabled is true | An email login for an unknown address creates the account. |
| `auth.passkeys.enabled` |  | Passkeys ([passwordless.md](../auth/passwordless.md)). Not written: off. |
| `auth.passkeys.rp-id` | When auth.passkeys.enabled is true | The domain passkeys belong to: the host of the frontend's url or a parent domain. |
| `auth.passkeys.rp-name` | When auth.passkeys.enabled is true | The app's name devices show. |
| `auth.two-factor.enabled` |  | Two-factor authentication ([two-factor.md](../auth/two-factor.md)). Not written: off. |
| `auth.two-factor.issuer` | When auth.two-factor.enabled is true | The name authenticator apps show. |
| `auth.two-factor.required-roles` |  | Users with one of these roles must use two-factor authentication. A list. |
| `auth.login-server` |  | This app is the company's login server too ([login-server.md](../auth/login-server.md)). Not written: off. |
| `auth.external.issuer` | When auth.mode is external | The login server's issuer, where its discovery document is. |
| `auth.external.audience` | When auth.mode is external | The tokens must be made for this API. |
| `auth.external.client-id` | When auth.mode is external | The frontend's public client at the login server. |
| `auth.external.roles-claim` |  | external mode: where the token has the user's roles, e.g. realm_access.roles. Not written: the app's own, in ub.users.role. |
| `auth.external.scope` | When auth.mode is external | What the frontend asks the login server for, e.g. openid email profile. |
| `auth.providers.<provider>.client-id` |  | Login with a provider ([social-login.md](../auth/social-login.md) lists them, e.g. google): the OAuth client's id. |
| `auth.providers.<provider>.client-secret` |  | Login with a provider: the OAuth client's secret: ${…}. |
| `auth.providers.microsoft.tenant` | When auth.providers.microsoft.client-id is written | Login with Microsoft: common, consumers, organizations or a tenant id. |
| `auth.providers.cognito.domain` | When auth.providers.cognito.client-id is written | Login with Amazon Cognito: the user pool's domain, e.g. shop.auth.eu-west-1.amazoncognito.com. |
| `auth.providers.cognito.region` | When auth.providers.cognito.client-id is written | Login with Amazon Cognito: the user pool's region, e.g. eu-west-1. |
| `auth.providers.cognito.user-pool-id` | When auth.providers.cognito.client-id is written | Login with Amazon Cognito: the user pool's id. |
| `auth.providers.gitlab.issuer` |  | Login with GitLab: your own GitLab, e.g. https://git.example.com. Not written: gitlab.com. |
| `auth.providers.paypal.environment` | When auth.providers.paypal.client-id is written | Login with PayPal: PayPal's test accounts, or the real ones. One of: `sandbox`, `live`. |
| `auth.providers.salesforce.environment` | When auth.providers.salesforce.client-id is written | Login with Salesforce: Salesforce's test accounts, or the real ones. One of: `sandbox`, `production`. |
| `auth.providers.apple.client-id` |  | Login with Apple: the Services ID. |
| `auth.providers.apple.team-id` |  | Login with Apple: the team's id. |
| `auth.providers.apple.key-id` |  | Login with Apple: the key's id. |
| `auth.providers.apple.private-key` |  | Login with Apple: the key's .p8 file, as PEM: ${…}. |
| `auth.providers.apple.bundle-id` |  | Login with Apple: the iPhone app's bundle id, for Apple's own dialog in it. Not written: no app. |
| `auth.providers.oidc.issuer` |  | Login with any OpenID Connect provider: its issuer. |
| `auth.providers.oidc.client-id` |  | OpenID Connect provider: the client's id. |
| `auth.providers.oidc.client-secret` |  | OpenID Connect provider: the client's secret: ${…}. |
| `auth.providers.oidc.name` | When auth.providers.oidc.issuer is written | OpenID Connect provider: the login button's label. |
| `email.from` | When email.smtp.host is written | The sender, e.g. My App &lt;no-reply@example.com&gt;. |
| `email.smtp.host` |  | The SMTP server. Not written: no email is sent; on this machine, they are written to the log. |
| `email.smtp.port` | When email.smtp.host is written | The SMTP server's port. From 0 to 65535. |
| `email.smtp.username` |  | The SMTP account. Not written: no login. |
| `email.smtp.password` |  | The SMTP account's password: ${…}. |
| `email.smtp.security` | When email.smtp.host is written | starttls (port 587), tls (port 465) or none (e.g. Mailpit). One of: `starttls`, `tls`, `none`. |
| `email.built-in.ub-verification.subject` |  | Single-line subject without template variables. |
| `email.built-in.ub-verification.text` |  | Plain text body. Supports {{ to }}, {{ link }}, {{ appUrl }}. |
| `email.built-in.ub-verification.html` |  | Inline HTML. Supports {{ to }}, {{ link }}, {{ appUrl }}. |
| `email.built-in.ub-verification.html-file` |  | An .html file in the Unobase folder, relative to unobase.yaml. |
| `email.built-in.ub-password-reset.subject` |  | Single-line subject without template variables. |
| `email.built-in.ub-password-reset.text` |  | Plain text body. Supports {{ to }}, {{ link }}, {{ appUrl }}. |
| `email.built-in.ub-password-reset.html` |  | Inline HTML. Supports {{ to }}, {{ link }}, {{ appUrl }}. |
| `email.built-in.ub-password-reset.html-file` |  | An .html file in the Unobase folder, relative to unobase.yaml. |
| `email.built-in.ub-email-login.subject` |  | Single-line subject without template variables. |
| `email.built-in.ub-email-login.text` |  | Plain text body. Supports {{ to }}, {{ link }}, {{ code }}, {{ appUrl }}. |
| `email.built-in.ub-email-login.html` |  | Inline HTML. Supports {{ to }}, {{ link }}, {{ code }}, {{ appUrl }}. |
| `email.built-in.ub-email-login.html-file` |  | An .html file in the Unobase folder, relative to unobase.yaml. |
| `email.built-in.ub-passkey-added.subject` |  | Single-line subject without template variables. |
| `email.built-in.ub-passkey-added.text` |  | Plain text body. Supports {{ to }}, {{ link }}, {{ passkeyName }}, {{ appUrl }}. |
| `email.built-in.ub-passkey-added.html` |  | Inline HTML. Supports {{ to }}, {{ link }}, {{ passkeyName }}, {{ appUrl }}. |
| `email.built-in.ub-passkey-added.html-file` |  | An .html file in the Unobase folder, relative to unobase.yaml. |
| `email.built-in.ub-provider-linked.subject` |  | Single-line subject without template variables. |
| `email.built-in.ub-provider-linked.text` |  | Plain text body. Supports {{ to }}, {{ link }}, {{ providerName }}, {{ appUrl }}. |
| `email.built-in.ub-provider-linked.html` |  | Inline HTML. Supports {{ to }}, {{ link }}, {{ providerName }}, {{ appUrl }}. |
| `email.built-in.ub-provider-linked.html-file` |  | An .html file in the Unobase folder, relative to unobase.yaml. |
| `email.built-in.ub-two-factor-enabled.subject` |  | Single-line subject without template variables. |
| `email.built-in.ub-two-factor-enabled.text` |  | Plain text body. Supports {{ to }}, {{ link }}, {{ appUrl }}. |
| `email.built-in.ub-two-factor-enabled.html` |  | Inline HTML. Supports {{ to }}, {{ link }}, {{ appUrl }}. |
| `email.built-in.ub-two-factor-enabled.html-file` |  | An .html file in the Unobase folder, relative to unobase.yaml. |
| `email.built-in.ub-two-factor-disabled.subject` |  | Single-line subject without template variables. |
| `email.built-in.ub-two-factor-disabled.text` |  | Plain text body. Supports {{ to }}, {{ link }}, {{ appUrl }}. |
| `email.built-in.ub-two-factor-disabled.html` |  | Inline HTML. Supports {{ to }}, {{ link }}, {{ appUrl }}. |
| `email.built-in.ub-two-factor-disabled.html-file` |  | An .html file in the Unobase folder, relative to unobase.yaml. |
| `email.built-in.ub-recovery-code-used.subject` |  | Single-line subject without template variables. |
| `email.built-in.ub-recovery-code-used.text` |  | Plain text body. Supports {{ to }}, {{ link }}, {{ codesLeft }}, {{ appUrl }}. |
| `email.built-in.ub-recovery-code-used.html` |  | Inline HTML. Supports {{ to }}, {{ link }}, {{ codesLeft }}, {{ appUrl }}. |
| `email.built-in.ub-recovery-code-used.html-file` |  | An .html file in the Unobase folder, relative to unobase.yaml. |
| `email.built-in.ub-account-exists.subject` |  | Single-line subject without template variables. |
| `email.built-in.ub-account-exists.text` |  | Plain text body. Supports {{ to }}, {{ link }}, {{ appUrl }}. |
| `email.built-in.ub-account-exists.html` |  | Inline HTML. Supports {{ to }}, {{ link }}, {{ appUrl }}. |
| `email.built-in.ub-account-exists.html-file` |  | An .html file in the Unobase folder, relative to unobase.yaml. |
| `email.built-in.ub-password-changed.subject` |  | Single-line subject without template variables. |
| `email.built-in.ub-password-changed.text` |  | Plain text body. Supports {{ to }}, {{ link }}, {{ appUrl }}. |
| `email.built-in.ub-password-changed.html` |  | Inline HTML. Supports {{ to }}, {{ link }}, {{ appUrl }}. |
| `email.built-in.ub-password-changed.html-file` |  | An .html file in the Unobase folder, relative to unobase.yaml. |
| `email.built-in.ub-email-change.subject` |  | Single-line subject without template variables. |
| `email.built-in.ub-email-change.text` |  | Plain text body. Supports {{ to }}, {{ link }}, {{ newEmail }}, {{ appUrl }}. |
| `email.built-in.ub-email-change.html` |  | Inline HTML. Supports {{ to }}, {{ link }}, {{ newEmail }}, {{ appUrl }}. |
| `email.built-in.ub-email-change.html-file` |  | An .html file in the Unobase folder, relative to unobase.yaml. |
| `email.built-in.ub-account-deleted.subject` |  | Single-line subject without template variables. |
| `email.built-in.ub-account-deleted.text` |  | Plain text body. Supports {{ to }}, {{ link }}, {{ appUrl }}. |
| `email.built-in.ub-account-deleted.html` |  | Inline HTML. Supports {{ to }}, {{ link }}, {{ appUrl }}. |
| `email.built-in.ub-account-deleted.html-file` |  | An .html file in the Unobase folder, relative to unobase.yaml. |
| `email.custom.<name>.overrides` |  | Your own email, under a name of yours ([email.md](../features/email.md)): the built-in one that it replaces, for the apps that use it (apps.&lt;name&gt;.emails). Not written: a new email, which your code sends. One of: `ub-verification`, `ub-password-reset`, `ub-email-login`, `ub-account-exists`, `ub-email-change`. |
| `email.custom.<name>.app` |  | Your new email, sent with ub.sendTemplate or ub.send_template: the app it opens, one of the frontends, whose address is {{ appUrl }}. Not written: the main one. |
| `email.custom.<name>.subject` |  | Your own email's subject, on one line. It and the text are required. All three support the values it is sent with, {{ to }}, {{ appUrl }} and {{ t.… }}. |
| `email.custom.<name>.text` |  | Your own email's plain text. |
| `email.custom.<name>.html` |  | Your own email's HTML, written here. |
| `email.custom.<name>.html-file` |  | Your own email's HTML: an .html file in the Unobase folder, relative to unobase.yaml. |
| `storage.type` | Yes | Where files go: local (disk) or s3. One of: `local`, `s3`. |
| `storage.max-file-size-mb` | Yes | The largest file accepted, in MB. From 1 to 1024. |
| `storage.allowed-types` |  | The content types accepted, e.g. [image/*, application/pdf]. Not written: any. A list. |
| `storage.public-url` |  | Public bucket or CDN base URL for file links in the API and frontend. Defaults to the backend's public file route. |
| `storage.local.path` | When storage.type is local | The folder of the files, which the backend can write in. Relative: from unobase.yaml's folder (unobase backend-config writes it so). |
| `storage.s3.endpoint` |  | s3: the service's URL. Not written: AWS S3. |
| `storage.s3.region` | When storage.type is s3 | The region, e.g. auto, us-east-1. |
| `storage.s3.bucket` | When storage.type is s3 | The bucket of private files. |
| `storage.s3.public-bucket` | When storage.type is s3 | The bucket of public files: another one, which anyone can read. |
| `storage.s3.access-key` | When storage.type is s3 | The access key. |
| `storage.s3.secret-key` | When storage.type is s3 | The secret key: ${…}. |
| `storage.s3.path-style` | When storage.type is s3 | Bucket in the path (most S3 services), not in the host name. |
| `storage.s3.create-bucket` |  | s3: create the buckets when they don't exist, and let anyone read the public one. Not written: off. |
| `realtime.retention-hours` | Yes | How long saved messages are kept, for apps that come back after a disconnect. From 1 to 8760. |
| `jobs.concurrency` | Yes | Jobs this instance runs at once. 0: none, and no schedules. From 0 to 100. |
| `jobs.timeout-seconds` | Yes | How long a job may take, in seconds. Past it, the attempt fails and is tried again, and its place is free. From 1 to 86400. |
| `jobs.retention-days` | Yes | Done and failed jobs are deleted after this many days. From 1 to 3650. |
| `push.public-key` |  | Push notifications ([push.md](../features/push.md)): the public key, from npx web-push generate-vapid-keys. Not written: off. |
| `push.private-key` | When push.public-key is written | Its private key: ${…}. |
| `push.contact` | When push.public-key is written | Where the push services can reach you about them, e.g. mailto:admin@example.com. |
| `services.s3-console` |  | local only: the port of RustFS's console (S3), on this machine. From 1 to 65535. |
| `services.mailpit` |  | local only: the port of Mailpit's page, where this machine's emails are. From 1 to 65535. |
| `services.mailpit-smtp` |  | local only: the port of Mailpit's SMTP server, where the backend sends this machine's emails (the local email.smtp.port). From 1 to 65535. |
| `services.keycloak` |  | local only: the port of Keycloak (unobase compose --profile keycloak), on this machine. From 1 to 65535. |
<!-- settings-table:end -->

### Variables of the machine

Not settings, so not in the file: how this process runs. The framework reads these two, and no other variable of its own: they choose which settings, before any file is read.

| Variable | What |
|---|---|
| `UB_ENV` | The environment the backend runs with: `local` (default), `staging`, `production` or the project's own. For `unobase migrate`, it names the database to migrate, and selects `db/seeds/<env>` (no seeds in production). `unobase up` and `unobase db-reset` are for this machine only: they don't read it |
| `UB_DEV_MODE` | Dev mode: `true` or `false` (default). See [Dev mode and environment](#dev-mode-and-environment) |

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
| `nx run demo-backend:serve`, `nx dev demo-backend` | on (`UB_DEV_MODE=true`: the targets) | `local` |
| CI and E2E (`tools/start-backend.sh`) | off (unset) | `local` |
| Staging server | off | `staging` |
| Production server | off | `production` |

**Dev mode** changes behavior:

| | On | Off (default) |
|---|---|---|
| Exposed functions | Re-checked at most once a second: after `migrate`, new and changed functions are picked up without a restart | Read once at startup: a deploy restarts the backend |
| Unexpected errors (500) | The message is the real error, to help debugging | `Internal error`: no internals sent to the client |
| API documentation (`/api/openapi.json`, `/api/docs`) | Served ([openapi.md](../database/openapi.md)) | 404 |
| The login server's `http://localhost` redirect URIs | In the `local` environment, dev mode or not | The same |

Off when unset, so a server that forgets the variable is safe. Only the dev tools (the Nx serve targets) turn it on. **Debugging a deployment:** `UB_DEV_MODE=true` works in any environment, for the error details and the API docs; the backend then warns at startup that they are public, and its shortcuts for the developer's machine (the login server's `http://localhost` redirects) stay off. Turn it off when you are done. The session cookie is not dev mode's: `auth.cookie-secure` says it, in each environment (`false` locally, on plain HTTP).

**Environment** selects data and configuration: the `unobase/db/seeds/<env>` folder applied by the migrate step (none in production), and its settings, `unobase.yaml`'s with its own `unobase-<env>.yaml` if it has one (database, storage, secrets as `${…}`).

**Your own environments.** `local`, `staging` and `production` are the usual ones (`unobase init` makes the seeds folders of the first two: seeds never run in production). A project may add others (`qa`, `demo`, `preprod`…): any name of lowercase letters, digits and dashes, with a `unobase/db/seeds/<name>` folder.

- **The folder must exist**, even if empty (keep a `.gitkeep` in it: Git drops empty folders). Without it, `unobase migrate` stops: a typo can't silently skip the seeds. `unobase new seed <name> --env qa` makes the folder; the environment runs with `unobase.yaml`'s settings, and `unobase-qa.yaml` changes what differs, if anything.
- **Behaves like staging and production:** only `local` loosens anything (plain `http:` redirect URIs on `localhost`, no warning without SMTP or with `auth.rate-limit.enabled: false`).

Both are **decided by `UB_ENV` and `UB_DEV_MODE`**, variables set where the backend runs (the Nx serve targets, CI, the servers): the same files serve every environment.

### Deployment-specific code

There are no profiles: a project branches on `config.environment` and `config.devMode`.

## The frontend

The frontend reads its settings **at startup** from `config.json` (`app`, `backendUrl`, `storageUrl`, `defaultLocale`, `authClientId`, `devMode`), which `unobase frontend-config` writes, so one build serves every environment. See [client.md](client.md#runtime-configuration-configjson) and [deployment.md](../deploy/README.md#the-frontend).
