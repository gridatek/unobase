# Authentication on Better Auth (Node)

> Status: **built**: Better Auth's own endpoints, under `/api/auth`: email and password ([authentication.md](authentication.md)); login providers ([social-login.md](social-login.md)); email login and passkeys ([passwordless.md](passwordless.md)); two-factor ([two-factor.md](two-factor.md)); a Unobase app as the company's login server ([login-server.md](login-server.md)); any other plugin of Better Auth ([plugins.md](plugins.md)). External mode, for apps whose accounts are on a login server such as Keycloak, doesn't use it ([external-auth.md](external-auth.md)).

See also: [authentication.md](authentication.md) (the rules, and the user in PostgreSQL) · [social-login.md](social-login.md) · [passwordless.md](passwordless.md) · [two-factor.md](two-factor.md) · [external-auth.md](external-auth.md)

## The decision

The backend's authentication runs on **[Better Auth](https://better-auth.com)**, a TypeScript auth library, **inside** the backend (`@unobase/auth`). It brings, as plugins, what the auth pages describe: social login, email link and code, passkeys, two-factor, and the login server for the company apps.

**Why:** these features are security-sensitive and large; written ourselves, they would take months. Better Auth is maintained by a team that does only auth.

**Its endpoints are served as they are**, with its own names, answers and errors: its client, its documentation and the interfaces made for it ([Better Auth UI](https://github.com/better-auth-ui/better-auth-ui)) work with your backend, and what you learn or write is about Better Auth, not Unobase. `projects/react` is an example: the login, account and security pages are Better Auth UI's.

**What stays Unobase's:**
- Where its tables are: in `ub`, created by the framework's migrations ([migrations.md](../database/migrations.md#the-frameworks-sql)), with UUID ids; project tables reference `ub.users (id)`.
- The request flow: the session gives the user, the backend sets `app.user_id`, which the functions and the policies read ([authentication.md](authentication.md#passing-the-user-to-postgresql)). `ub.user_id()`, `email_verified()`, roles and `has_role()` are Unobase's.
- The settings, in `unobase.yaml`: a plugin is on or off there, no code to write.
- The emails, sent from SQL with your [templates](../features/email.md#built-in-emails).

**Rejected:** our own implementation on libraries (much more work and security risk); Better Auth as a separate service (a sidecar: only useful for a backend not in Node); Supabase's auth server (its own schema and sessions, a Go service).

## What Unobase adds

As Better Auth's own options and hooks (`framework/packages/auth/src/rules.ts`), so its clients see nothing new:

| Where | What |
|---|---|
| Emails | One of each kind a minute per address, 5 an hour; a user is told of a new password, a new passkey, a login provider linked, two-factor on or off, a recovery code used, an account deleted |
| Wrong passwords | 10 in a row lock the account's login by password for 15 minutes, the `username` and `phoneNumber` plugins' too ([authentication.md](authentication.md#endpoints-and-sessions)) |
| Links | A path (`callbackURL: '/welcome'`) is a page of the frontend, not of the backend |
| A new account | Your [`ub.may_sign_up()`](authentication.md#who-may-sign-up) says who may have one (`SIGNUP_NOT_ALLOWED`) |
| The session's user | Their [roles](authentication.md#roles) as a list, `roles`, next to Better Auth's `role` |
| A role | A lowercase word (`INVALID_ROLE`) |
| An admin's actions | Served where the [admin feature](../features/admin.md#the-users) is; the user is told by email of a new password or a deleted account. The last admin stays one (`LAST_ADMIN`); a list of users that can't be read is an error, not an empty list |
| Logging out while [acting as a user](../features/admin.md#the-users) | Ends the admin's own session too |
| Signing up again with an address never confirmed | The new link gives the account the new password: whoever came first can't log in with theirs |
| A password reset by its link | Confirms the address; the other reset links stop working |
| Login providers | Linked by themselves to an account only when both emails are confirmed ([social-login.md](social-login.md#linking-accounts)). `auth.require-verified-email` is for them too |
| The last way to log in | Can't be removed, a passkey neither; only what works counts |
| Two-factor | Asked after an emailed code too; a code works once; the session keeps that it passed it, for [`ub.two_factor()`](two-factor.md#requiring-it) |
| A passkey, two-factor | Need a confirmed address to be added, or turned on |
| Deleting an account | Refused whole when a table of yours keeps the user ([account.md](account.md#deleting-the-account)); the files go too |

Not served: the `emailOTP` plugin's codes for anything but logging in, registering a login server's apps (SQL does it: [login-server.md](login-server.md#registering-an-app)), and `/api/auth/token`.

## Database

**Better Auth's own tables, as its generator makes them, with our names**, in the schema `ub`: its `session.userId` is `ub.sessions.user_id`. A table is plural and its columns are in snake_case, its plugins' too, so SQL needs no quotes. It's Better Auth's own option (`modelName` and `fields`, [Better Auth: database](https://better-auth.com/docs/concepts/database)): in TypeScript and in its API, its names stay.

| Table | Notes |
|---|---|
| `ub.users` | `id uuid`; `email`, `name`, `email_verified` (boolean, read by `ub.email_verified()`), `image`, `role`, `banned`, `ban_reason`, `ban_expires`, `created_at`, `updated_at` |
| `ub.sessions` | `token`, `expires_at`, `ip_address`, `user_agent`, `user_id`, `impersonated_by` |
| `ub.accounts` | One row per way to log in: `provider_id` (`credential` for the password, `google`, …), `account_id`, the password hash, the provider's tokens |
| `ub.verifications` | Email codes, password reset links |
| `ub.rate_limits` | Its rate limits, stored in the database so they hold across instances, and the wrong passwords per email |
| `ub.passkeys`, `ub.two_factors`, `ub.oauth_clients`, … | Its plugins'. A project's own plugins: in its migrations ([plugins.md](plugins.md)) |

- **Ours, in them:** `two_factor` in `ub.sessions`, a field added [with Better Auth's own option](https://better-auth.com/docs/concepts/database#extending-core-schema): the session passed a second step. And a unique rule on `ub.accounts (provider_id, account_id)`: the same login sent twice at once doesn't link a provider's account twice.
- **UUIDs:** Better Auth's ids are `uuid`, generated by PostgreSQL.
- **Passwords:** Better Auth's default hashing (scrypt), or [another app's](existing-users.md) until the user's first login, at most three at a time, so that people logging in don't slow everyone else ([under load](../deploy/README.md#under-load)).
- **Transactions are on:** a sign-up that fails halfway leaves no user behind. A `before` hook of your plugin runs inside one: through another connection (`ub.db`), it doesn't see what the transaction wrote yet. An `after` hook runs once it is saved.
- **Checked against Better Auth's:** an integration test lets its generator make the tables in an empty database, and fails if ours differ (columns, types, keys, indexes). Upgrading the version we test with is then: bump it, run the test, change the framework migrations for what changed (in place before 1.0, a new migration after).
- **Better Auth's version is the builder's:** `@unobase/auth` takes it as a peer dependency, `>=1.7.32` (the version tested), and the builder's backend lists it in its `package.json` ([backend.md](../get-started/backend.md#versions)). The builder applies a security fix without waiting for us. A newer minor version may expect columns our migrations don't have yet: the backend then doesn't start, and gives the SQL to add ([plugins.md](plugins.md#upgrading-better-auth)). The version tested is the one in the repository's lockfile, and the schema test above runs with it.

## Sessions and requests

- **Browsers:** an httpOnly cookie with the session token, signed with `auth.secret`. **Other clients:** its `bearer` plugin, `Authorization: Bearer <token>` (the client's token mode), the signed token only (`requireSignature`): the one a page's scripts can read in `get-session` opens nothing.
- **Each request:** the backend asks Better Auth for the session (`auth.api.getSession({ headers })`), then runs the request as that user. Read from the database each time: a session that ended stops at once. When Better Auth extends it, once a day, the answer carries its cookies. Its own endpoints, under `/api/auth`, find the session themselves.
- **Realtime:** the same check when the connection opens, and the `{"type": "auth"}` message for apps with a token ([realtime.md](../features/realtime.md)).
- **CORS and cookies:** Better Auth's trusted origins = your [apps](../get-started/configuration.md#the-apps)' addresses (the backend's CORS origins); the cookie is `HttpOnly`, `SameSite=Lax`, and `Secure` when `auth.cookie-secure` says so.

## Endpoints

| Path | What |
|---|---|
| `/api/auth/*` | **Better Auth's**: `/api/auth/sign-in/email`, `/api/auth/get-session`, `/api/auth/list-sessions`, … and those of the [project's plugins](plugins.md) |
| `GET /api/auth/config` | Unobase's: the ways to log in that are on, or the login server of external mode (`client.authConfig()`) |
| `GET /api/auth/providers/<id>/login`, `/api/auth/providers/<id>/link` | Unobase's: a login provider for clients without cookies ([social-login.md](social-login.md#without-cookies-a-mobile-app)) |

In dev mode, the [API's documentation](../database/openapi.md#served-in-dev-mode-only) (`/api/docs`) lists all of them.

## Emails

Better Auth’s callbacks call `ub.send_auth_email` to enqueue a `send_email` job. [Your templates of them](../features/email.md#built-in-emails) render in the worker unless the project already supplied a message through the [SQL hook](authentication.md#email-texts).

## Plugins

| Plugin | On with | Rules |
|---|---|---|
| `bearer`, `customSession` (the roles as a list), `oneTimeToken` | Always | [authentication.md](authentication.md) |
| `admin` (roles, bans) | Always; its endpoints with the `admin()` feature | [admin.md](../features/admin.md#the-users) |
| Login providers (every one of Better Auth's), and `genericOAuth` (any OpenID Connect provider) | `auth.providers.<id>` | [social-login.md](social-login.md) |
| `emailOTP` | `auth.email-login.enabled` | [passwordless.md](passwordless.md#email-link-or-code) |
| `passkey` (`@better-auth/passkey`) | `auth.passkeys.enabled` | [passwordless.md](passwordless.md#passkeys) |
| `twoFactor` | `auth.two-factor.enabled` | [two-factor.md](two-factor.md) |
| `oauthProvider` (`@better-auth/oauth-provider`) and `jwt` | `auth.login-server` | [login-server.md](login-server.md) |

Any other plugin is the project's to add: [plugins.md](plugins.md).

## Settings

| Setting | |
|---|---|
| `auth.secret` | **Required:** signs cookies and encrypts secrets (at least 32 characters). `unobase init` writes a made-up one for this machine in `unobase-local.yaml`, and `${<PROJECT>_AUTH_SECRET}` for the others. Losing it logs everyone out and breaks two-factor |
| The other auth settings | `auth.require-verified-email`, `auth.cookie-secure`, … ([configuration.md](../get-started/configuration.md#every-setting)) |
| Per plugin | On its page: `auth.providers.google.client-id`… ([social-login.md](social-login.md#providers)), `auth.passkeys.enabled`… ([passwordless.md](passwordless.md#settings-1)) |
| The backend's `url` | The API's public URL, where providers send users back: the frontend's when it forwards `/api` |

## The client

Better Auth's own, on the Unobase client's session: `createAuthClient(client.authOptions)` ([client.md](../get-started/client.md#logging-in-better-auths-client)).

## Choices

- **Session tokens are stored as given to the client**, as Better Auth does: it has no option to hash them. Accepted: the app's database account can already read and change every table.
- **The session cookie is `SameSite=Lax`**, not `Strict`: after a social login provider's redirect, the first page load of the app is cross-site and wouldn't send a `Strict` cookie.
- **Password reset logs out everywhere** (`revokeSessionsOnPasswordReset: true`).
- **The verification link is Better Auth's**, a signed token valid 24 hours: opened twice, it confirms the same address again, and logs nobody in.
