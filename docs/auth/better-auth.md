# Authentication on Better Auth (Node)

> Status: **all 7 steps built** (2026-12-06): the core, under today's `/auth/*` endpoints; social login ([social-login.md](social-login.md)); email login and passkeys ([passwordless.md](passwordless.md)); two-factor ([two-factor.md](two-factor.md)); external mode, for apps whose accounts are on a login server such as Keycloak ([external-auth.md](external-auth.md)); a Unobase app as that login server ([login-server.md](login-server.md)).

See also: [authentication.md](authentication.md) (the endpoints and rules, built on this) · [social-login.md](social-login.md) · [passwordless.md](passwordless.md) · [two-factor.md](two-factor.md) · [external-auth.md](external-auth.md)

## The decision

The backend's authentication moves to **[Better Auth](https://better-auth.com)**, a TypeScript auth library, running **inside** the backend (it supports Hono). It brings, as plugins, what the four design pages describe: social login, email link and code, passkeys, two-factor, and the login server for the company apps.

**Why:** these features are security-sensitive and large; written ourselves, they would take months. Better Auth is maintained by a team that does only auth.

**What stays Unobase's:**
- The database: Better Auth's tables live in `ub_auth`, created by **our** framework migrations ([migrations.md](../database/migrations.md#the-frameworks-sql)), with UUID ids; project tables keep referencing `ub_auth.users (id)`.
- The request flow: the session gives the user, the backend sets `authenticated` and `app.user_id`, RLS does the rest ([authentication.md](authentication.md#passing-the-user-to-postgresql)). `ub_auth.user_id()`, `email_verified()`, roles and `has_role()` are unchanged.
- Emails: Better Auth's email callbacks go through `ub_email.send` and the `protected.auth_email` hook ([authentication.md](authentication.md#email-texts)).
- The API the client sees today, for what exists today (see [Endpoints](#endpoints)).

**Rejected:** our own implementation on libraries (much more work and security risk); Better Auth as a separate service (a sidecar: only useful for a backend not in Node); Supabase's auth server (its own schema and sessions, a Go service).

## The four design pages

They stay, as **the rules we want**, and Better Auth is configured to follow them: linking accounts only with a verified email, an email always required, the last way to log in never removed, two-factor not asked after a passkey, the secrets and limits. Where Better Auth can't follow a rule, this page says so and we decide. Their "how it is built" parts (our own flows, tables, libraries) are replaced by this page; each gets a status line pointing here.

## Database

Better Auth's core tables, in `ub_auth`, with our names (`modelName` and `fields` mapping, [Better Auth: database](https://better-auth.com/docs/concepts/database)):

| Better Auth | Unobase table | Notes |
|---|---|---|
| `user` | `ub_auth.users` | `id uuid`; `email`, `name`, `email_verified` (boolean), `image`, `created_at`, `updated_at`. `ub_auth.email_verified()` reads the boolean |
| `session` | `ub_auth.sessions` | `token`, `expires_at`, `ip_address`, `user_agent`, `user_id` |
| `account` | `ub_auth.accounts` | One row per way to log in: `provider_id` (`credential` for the password, `google`, …), `account_id`, the password hash, the provider's tokens |
| `verification` | `ub_auth.verifications` | Email links and codes, password reset |
| Plugins | `ub_auth.passkeys`, `ub_auth.two_factors`, … | Added with each plugin, in the auth migrations (in place before 1.0) |
| — | `ub_auth.user_roles` | **Ours**, unchanged: app roles stay a Unobase feature (`grant_role`, `has_role`) |
| — | `ub_auth.rate_limits` | Better Auth's rate limits stored in the database, so they hold across instances |

- **UUIDs:** Better Auth's id generator set to `crypto.randomUUID()`, so ids are `uuid` like today and foreign keys don't change.
- **Passwords:** Better Auth's `password.hash` and `password.verify` left at Better Auth's default (scrypt). Nothing is released, so no stored hash has to keep working.
- **The schema is ours, checked against Better Auth's:** an integration test asks Better Auth which tables and columns it expects (its migration planner, without applying anything) and fails if our database differs. Upgrading the version we test with is then: bump it, run the test, change the framework migrations for what changed (in place before 1.0, a new migration after).
- **Better Auth's version is the builder's** (decided 2026-12-07): `@unobase/auth` takes it as a peer dependency, `>=1.7.29` (the version tested), and the builder's backend lists it in its `package.json` ([backend.md](../get-started/backend.md#versions)). The builder applies a security fix without waiting for us. A newer minor version may expect tables our migrations don't have yet: the version tested is the one in the repository's lockfile, and the schema test above runs with it.
- **No data to move:** the framework is not released, so the auth migrations (`V1__create_auth.sql`, `V7__auth_email_verification.sql`) are **rewritten in place** to Better Auth's tables, not followed by a migration that converts them. The demo's database is recreated (`unobase db-reset`). Until 1.0, every change is made in place the same way; from 1.0 on, changes are new migrations ([migrations.md](../database/migrations.md#the-frameworks-sql)).

## Sessions and requests

- **Browsers:** Better Auth's session cookie (httpOnly, signed with `auth.secret`). **Other clients:** its `bearer` plugin, `Authorization: Bearer <token>`, as today's token mode.
- **Each request:** the backend asks Better Auth for the session (`auth.api.getSession({ headers })`), then runs the request as today. Better Auth's short cookie cache avoids a database read on most requests.
- **Realtime:** the same check when a stream or socket opens, and the `{"type": "auth"}` message for token clients ([realtime.md](../features/realtime.md)).
- **CORS and cookies:** Better Auth's trusted origins = `frontend.url`, `admin-frontend.url` and `cors-origins` (the backend's CORS origins); cookie attributes follow today's settings (`auth.cookie-secure`, `SameSite`).

## Endpoints

| Path | What |
|---|---|
| `POST /auth/signup`, `/auth/login`, `/auth/logout`, `GET /auth/me`, `POST /auth/verify-email`, `/auth/resend-verification`, `/auth/forgot-password`, `/auth/reset-password` | **Today's endpoints, kept** with the same requests and answers, implemented by calling Better Auth on the server (`auth.api.signInEmail(…)`, …). The client and the E2E tests keep one API |
| `/auth/*` (Better Auth's own paths: `/auth/sign-in/social`, `/auth/callback/<provider>`, `/auth/list-accounts`, …; later `/auth/email-otp/…`, `/auth/passkey/…`, …) | **New features**, served by Better Auth directly (its handler, after ours). Only the paths a step turns on are served (`SOCIAL_PATHS` in `framework/packages/auth/src/better-auth.ts`); the others answer 404. A session cookie set by `/auth/login` (the raw token) is passed to them as a Bearer token |

The paths don't collide: Better Auth's are `sign-in/email`, ours `login`. Ours appear in the API document ([openapi.md](../database/openapi.md)); Better Auth's are described in the pages of their step ([social-login.md](social-login.md#endpoints)).

## Emails

Better Auth's callbacks (`sendVerificationEmail`, `sendResetPassword`, the OTP and magic-link plugins' senders) call SQL: `ub_auth.send_auth_email(kind, recipient, link, …)`, so the email is a `send_email` job like today ([email.md](../features/email.md)), and the project's `protected.auth_email` hook changes its text. The links point at the frontend's pages (`frontend.url`), as today.

## Plugins, in build order

| Step | Plugin | Design rules from |
|---|---|---|
| 1 | Core: email and password, verification, reset; `bearer`; rate limits in the database | [authentication.md](authentication.md) |
| 2 | Social providers (Google, Microsoft, Apple, GitHub, Facebook) and `genericOAuth` (any OpenID Connect provider); account linking only with a verified email | [social-login.md](social-login.md) |
| 3 | `emailOTP` (the email's link carries the code to a frontend page; no `magicLink`, which logs in on a `GET`) | [passwordless.md](passwordless.md#email-link-or-code) |
| 4 | `passkey` (`@better-auth/passkey`), behind our `/auth/passkeys/*` endpoints; the challenge travels in the body | [passwordless.md](passwordless.md#passkeys) |
| 5 | `twoFactor` (TOTP, backup codes), behind our `/auth/two-factor/*` endpoints; the login's ticket travels in the body; `ub_auth.two_factor()` for SQL | [two-factor.md](two-factor.md#how-it-is-built) |
| 6 | The company apps on Keycloak (or any OpenID Connect provider): external mode, the backend checks its access tokens (`jose`), without Better Auth | [external-auth.md](external-auth.md) |
| 7 | One Unobase app as the company's login server instead of Keycloak: `@better-auth/oauth-provider` (the old `oidcProvider` plugin left Better Auth's core in 1.7) and its `jwt` plugin; the frontend's login page, apps registered from SQL, no consent page | [login-server.md](login-server.md) |

Each step: the plugin's tables in the auth migrations (in place), the schema test, integration tests, the client's methods, the demo, E2E.

## Settings

| Setting | |
|---|---|
| `auth.secret` | **New, required:** signs cookies and encrypts secrets (32 random bytes). The CLI writes a fresh one into a new project's `.env`. Losing it logs everyone out and breaks two-factor |
| Today's auth settings | Unchanged (`auth.require-verified-email`, `auth.cookie-secure`, …) |
| Per plugin | As in the design pages (`auth.providers.google.client-id`, …: [social-login.md](social-login.md#providers); later `auth.passkeys.enabled`, …) |
| `backend.url` | The API's public URL, where providers send users back. Default `frontend.url` |

## The client

Today's methods (`auth.login`, `auth.signup`, …) don't change. New features get methods on `client.auth` (`loginWith('google')`, `loginMethods`, `link`, …; later `emailLogin`, `passkeys`, `twoFactor`) that call Better Auth's endpoints directly, without its client library: the client stays without dependencies (decided at step 2).

## First: a spike

Before step 1, a short spike in a branch checks what this design assumes from Better Auth:

- its tables in `ub_auth` with our names and `uuid` ids, and the schema test;
- its handler next to our routes in Hono, cookie and bearer;
- calling it from our endpoints with today's answers;
- account linking configurable to "verified email only";

Anything that doesn't hold comes back here as a decision before building.

### Spike results (2026-12-06, Better Auth 1.7.29)

Code: commit `ad754a8`, `framework/backend/spike/` (`run.ts`: 23 checks, all pass, against a blank PostgreSQL); removed when step 1 was built.

**Holds:**
- **Tables:** `database.schemaName: 'ub_auth'` qualifies every statement, so no `search_path` trick. `modelName` and `fields` give our snake_case names; `generateId: 'uuid'` gives `uuid` ids (Better Auth leaves them to `gen_random_uuid()`). The driver stays postgres.js, through Kysely's `kysely-postgres-js` dialect.
- **The schema test:** `getMigrations()` (from `better-auth/db/migration`) on our hand-written SQL plans nothing, and reports a missing column. It only checks Better Auth's own columns: a column we add must have a default, or Better Auth's inserts fail. Better Auth also checks the schema itself at first use (`validateSchema`, on by default).
- **Signup:** Better Auth requires `name`; an empty string works, so our signup stays `{email, password}`. The password is in `ub_auth.accounts` (`provider_id = 'credential'`), hashed with scrypt.
- **Sessions:** cookie and bearer (`set-auth-token` header) both work with `getSession`.
- **Hono:** our routes are registered first, then `app.on(['GET', 'POST'], '/auth/*', (c) => auth.handler(c.req.raw))`. Two paths are on both sides, and ours win: `POST /auth/reset-password`, and `/auth/verify-email` (Better Auth's is a `GET`, ours a `POST`).
- **Our endpoints on `auth.api`:** `/auth/login` gives today's `{user, token}` with Better Auth's cookie, and Better Auth's errors map to ours (`INVALID_EMAIL_OR_PASSWORD` → 401 `invalid_credentials`). Verification and reset work with the token passed to the email callbacks, so the links can point to the frontend (`frontend.url`) as today; Better Auth's own links point to its endpoints.
- **Rate limits:** stored in `ub_auth.rate_limits`. The client IP needs `advanced.ipAddress` (the `X-Forwarded-For` of our proxy).
- **Account linking:** in the types, not run (that needs a provider, step 2). Linking requires the local user's email to be verified by default (`requireLocalEmailVerified`), only for trusted providers or a verified provider email, and `disableImplicitLinking` turns it off. Unlinking the last account is refused by default (`allowUnlinkingAll: false`). That matches social-login.md.

**Differences from today, configured at step 1 (no decision needed):**
- **Password reset** keeps the other sessions unless `revokeSessionsOnPasswordReset: true`; today it logs out everywhere, so it gets set.
- **The cookie** is named `better-auth.session_token`; `advanced.cookiePrefix` changes it.
- **The verification link** carries a JWT (signed with `auth.secret`, valid 1 hour, not stored). Today's link is a random token stored hashed, used once. Verifying twice does no harm.

**Decided (2026-12-06):**
1. **Session tokens are stored as given to the client**, as Better Auth does: it has no option to hash them (today only their SHA-256 is stored). Accepted: the app's database account can already read and change every table. Not done: wrapping Better Auth's storage to hash them, our code inside it to re-check at each upgrade.
2. **The session cookie is `SameSite=Lax`** (Better Auth's default; today `Strict`): after a social login provider's redirect, the first page load of the app is cross-site and wouldn't send a `Strict` cookie.

## Build order

0. The spike.
1. Core on Better Auth: the auth migrations rewritten, today's endpoints on top of it; every existing test green, unchanged.
2–6. The plugins, one step each (table above).
