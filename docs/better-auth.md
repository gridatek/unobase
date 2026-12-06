# Authentication on Better Auth (Node)

> Status: **design, not built yet**. For review before building.

See also: [authentication.md](authentication.md) (today's auth, which this replaces in Node) · [social-login.md](social-login.md) · [passwordless.md](passwordless.md) · [two-factor.md](two-factor.md) · [external-auth.md](external-auth.md)

## The decision

The backend's authentication moves to **[Better Auth](https://better-auth.com)**, a TypeScript auth library, running **inside** the backend (it supports Hono). It brings, as plugins, what the four design pages describe: social login, email link and code, passkeys, two-factor, and the login server for the company apps.

**Why:** these features are security-sensitive and large; written ourselves, they would take months. Better Auth is maintained by a team that does only auth.

**What stays Unobase's:**
- The database: Better Auth's tables live in `ub_auth`, created by **our** framework migrations ([migrations.md](migrations.md#the-frameworks-sql)), with UUID ids; project tables keep referencing `ub_auth.users (id)`.
- The request flow: the session gives the user, the backend sets `authenticated` and `app.user_id`, RLS does the rest ([authentication.md](authentication.md#passing-the-user-to-postgresql)). `ub_auth.user_id()`, `email_verified()`, roles and `has_role()` are unchanged.
- Emails: Better Auth's email callbacks go through `ub_email.send` and the `private.auth_email` hook ([authentication.md](authentication.md#email-texts)).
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
| Plugins | `ub_auth.passkeys`, `ub_auth.two_factors`, … | Added with each plugin, by a new migration |
| — | `ub_auth.user_roles` | **Ours**, unchanged: app roles stay a Unobase feature (`grant_role`, `has_role`) |
| — | `ub_auth.rate_limits` | Better Auth's rate limits stored in the database, so they hold across instances |

- **UUIDs:** Better Auth's id generator set to `crypto.randomUUID()`, so ids are `uuid` like today and foreign keys don't change.
- **Passwords:** Better Auth's `password.hash` and `password.verify` left at Better Auth's default (scrypt). Nothing is released, so no stored hash has to keep working.
- **The schema is ours, checked against Better Auth's:** an integration test asks Better Auth which tables and columns it expects (its migration planner, without applying anything) and fails if our database differs. Upgrading Better Auth is then: bump the pinned version, run the test, write a framework migration for what changed.
- **Better Auth's version is pinned exactly** in `@unobase/server`: an upgrade is a deliberate change with that test.
- **No data to move:** the framework is not released, so the auth migrations (`V1__create_auth.sql`, `V7__auth_email_verification.sql`) are **rewritten in place** to Better Auth's tables, not followed by a migration that converts them. The demo's database is recreated (`unobase db-reset`). From the first release on, changes are new migrations, as for any framework migration.

## Sessions and requests

- **Browsers:** Better Auth's session cookie (httpOnly, signed with `UB_AUTH_SECRET`). **Other clients:** its `bearer` plugin, `Authorization: Bearer <token>`, as today's token mode.
- **Each request:** the backend asks Better Auth for the session (`auth.api.getSession({ headers })`), then runs the request as today. Better Auth's short cookie cache avoids a database read on most requests.
- **Realtime:** the same check when a stream or socket opens, and the `{"type": "auth"}` message for token clients ([realtime.md](realtime.md)).
- **CORS and cookies:** Better Auth's trusted origins = `UB_APP_URL` and `UB_CORS_ORIGINS`; cookie attributes follow today's settings (`UB_AUTH_COOKIE_SECURE`, `SameSite`).

## Endpoints

| Path | What |
|---|---|
| `POST /auth/signup`, `/auth/login`, `/auth/logout`, `GET /auth/me`, `POST /auth/verify-email`, `/auth/resend-verification`, `/auth/forgot-password`, `/auth/reset-password` | **Today's endpoints, kept** with the same requests and answers, implemented by calling Better Auth on the server (`auth.api.signInEmail(…)`, …). The client and the E2E tests keep one API |
| `/auth/*` (Better Auth's own paths: `/auth/sign-in/social`, `/auth/email-otp/…`, `/auth/passkey/…`, `/auth/two-factor/…`, …) | **New features**, served by Better Auth directly (its handler mounted at `/auth`, after ours) |

The paths don't collide: Better Auth's are `sign-in/email`, ours `login`. Both appear in the API document ([openapi.md](openapi.md)), Better Auth's from its OpenAPI plugin.

## Emails

Better Auth's callbacks (`sendVerificationEmail`, `sendResetPassword`, the OTP and magic-link plugins' senders) call SQL: `ub_auth.send_auth_email(kind, recipient, link, …)`, so the email is a `send_email` job like today ([email.md](email.md)), and the project's `private.auth_email` hook changes its text. The links point at the frontend's pages (`UB_APP_URL`), as today.

## Plugins, in build order

| Step | Plugin | Design rules from |
|---|---|---|
| 1 | Core: email and password, verification, reset; `bearer`; rate limits in the database | [authentication.md](authentication.md) |
| 2 | Social providers (Google, Microsoft, Apple, GitHub, Facebook) and `genericOAuth` (any OpenID Connect provider); account linking only with a verified email | [social-login.md](social-login.md) |
| 3 | `emailOTP` and `magicLink` | [passwordless.md](passwordless.md#email-link-or-code) |
| 4 | `passkey` | [passwordless.md](passwordless.md#passkeys) |
| 5 | `twoFactor` (TOTP, backup codes); `ub_auth.two_factor()` for SQL | [two-factor.md](two-factor.md) |
| 6 | The company apps: one Unobase app as the login server (`oidcProvider`), or Keycloak | [external-auth.md](external-auth.md) |

Each step: a framework migration for the plugin's tables, the schema test, integration tests, the client's methods, the demo, E2E.

## Settings

| Variable | |
|---|---|
| `UB_AUTH_SECRET` | **New, required:** signs cookies and encrypts secrets (32 random bytes). The CLI writes a fresh one into a new project's `.env`. Losing it logs everyone out and breaks two-factor |
| Today's auth settings | Unchanged (`UB_AUTH_REQUIRE_VERIFIED_EMAIL`, `UB_AUTH_COOKIE_SECURE`, …) |
| Per plugin | As in the design pages (`UB_AUTH_GOOGLE_CLIENT_ID`, `UB_AUTH_PASSKEYS`, …) |

## The client

Today's methods (`auth.login`, `auth.signup`, …) don't change. New features get methods on `client.auth` (`loginWith('google')`, `emailLogin`, `passkeys`, `twoFactor`, …) calling Better Auth's endpoints; whether they wrap Better Auth's own client or call its endpoints directly is decided at step 2 (smaller bundle vs less code).

## First: a spike

Before step 1, a short spike in a branch checks what this design assumes from Better Auth:

- its tables in `ub_auth` with our names and `uuid` ids, and the schema test;
- its handler next to our routes in Hono, cookie and bearer;
- calling it from our endpoints with today's answers;
- account linking configurable to "verified email only";

Anything that doesn't hold comes back here as a decision before building.

## Build order

0. The spike.
1. Core on Better Auth: the auth migrations rewritten, today's endpoints on top of it; every existing test green, unchanged.
2–6. The plugins, one step each (table above).
