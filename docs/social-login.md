# Social login (Google, Facebook, …)

> Status: **design, not built yet**. For review before building. Built before [external authentication](external-auth.md), which shares its model and its token checks.

See also: [authentication.md](authentication.md) (email and password) · [external-auth.md](external-auth.md) (company accounts in Keycloak) · [client.md](client.md)

## The need

A public app lets people sign up and log in with Google, Facebook, Apple, Microsoft or GitHub, as well as (or instead of) an email and a password. One person can use several of them on one account.

This is the **default mode** (`UB_AUTH_MODE=default`): the app owns its accounts. Internal apps that share the company's accounts use [external mode](external-auth.md); there, Keycloak itself can offer "Log in with Google" (identity brokering), with nothing to build on our side.

## One account, several ways to log in

```text
ub_auth.users        id (the app's own UUID), email, name, password_hash (null: no password)
ub_auth.identities   user_id → users, provider ('google', 'facebook', …), issuer, subject (the user's id there)
```

- **A password is one way to log in**, an identity another. A user can have a password, Google, both, or Google and GitHub.
- **Everything after login is unchanged:** a Unobase session (cookie or Bearer token), RLS, `ub_auth.user_id()`, roles, project tables referencing `ub_auth.users`.
- A user is found again by `(issuer, subject)`, never by email: an email can change, or belong to someone else at another provider.
- The same model serves [external mode](external-auth.md#the-users-table-a-local-copy), with one identity per user (`provider = 'external'`).

## Providers

| Provider | Protocol | Notes |
|---|---|---|
| **Google** | OpenID Connect | Verified email in the ID token |
| **Microsoft** | OpenID Connect | Personal and work accounts (`UB_AUTH_MICROSOFT_TENANT`, default `common`); the issuer contains the account's tenant, checked against the token |
| **Apple** | OpenID Connect | Sends the user back by `POST`; its client secret is a JWT the backend signs with the app's Apple key; the name comes only on the first login; the email may be a relay address (`…@privaterelay.appleid.com`) |
| **GitHub** | OAuth 2 + API | No ID token: the user from `/user`, the verified primary email from `/user/emails` |
| **Facebook** | OAuth 2 + Graph API | No ID token: the user from `/me?fields=id,name,email`; gives no "verified" flag (see [Linking](#linking-accounts)) |
| **Any OpenID Connect provider** | OpenID Connect | `UB_AUTH_OIDC_*`: a provider found from its issuer's discovery document (Keycloak, Auth0, GitLab, …) |

Google, Microsoft and Apple are presets of the generic OpenID Connect provider: one implementation, a few settings each. GitHub and Facebook are small adapters (two HTTP calls each).

A provider is on when its settings are set:

| Variable | Example |
|---|---|
| `UB_AUTH_GOOGLE_CLIENT_ID`, `UB_AUTH_GOOGLE_CLIENT_SECRET` | From Google Cloud's console |
| `UB_AUTH_MICROSOFT_CLIENT_ID`, `_CLIENT_SECRET`, `_TENANT` | `_TENANT`: `common`, `consumers`, `organizations` or a tenant id |
| `UB_AUTH_APPLE_CLIENT_ID`, `_TEAM_ID`, `_KEY_ID`, `_PRIVATE_KEY` | The Services ID, and the key to sign the client secret |
| `UB_AUTH_GITHUB_CLIENT_ID`, `_CLIENT_SECRET` | |
| `UB_AUTH_FACEBOOK_CLIENT_ID`, `_CLIENT_SECRET` | |
| `UB_AUTH_OIDC_ISSUER`, `_CLIENT_ID`, `_CLIENT_SECRET`, `_NAME` | `_NAME`: the button's label |
| `UB_AUTH_PASSWORD_LOGIN` | `false`: no email and password (signup, login and the password endpoints answer 404). Default `true` |

Each provider's redirect address is `UB_BACKEND_URL` + `/auth/providers/<provider>/callback`, registered once in its console. The backend refuses to start when a provider's settings are incomplete, and names the missing one.

## The login flow

The backend runs it (the app owns the accounts, so the provider's tokens never reach the frontend):

```text
frontend                     backend                                   Google
   │  GET /auth/providers/google/login?redirect=/projects
   │ ──────────────────────────▶ │  saves the flow, sets the flow cookie
   │ ◀───── 302 ──────────────── │
   │  ───────────────────────────────────────────────────────────────▶ │  the user logs in, agrees
   │  GET /auth/providers/google/callback?code=…&state=…               │
   │ ──────────────────────────▶ │  checks state + cookie, exchanges the code (PKCE),
   │                             │  checks the ID token, finds or creates the user,
   │                             │  opens a Unobase session
   │ ◀── 302 UB_APP_URL/projects │  (session cookie, or ?login_code=… in token mode)
```

- **The flow is stored in the database** (`ub_auth.login_flows`: state, PKCE verifier, nonce, where to go back, expiry 10 minutes, single use), so any instance can finish what another started, and no new secret is needed.
- **Bound to the browser that started it:** a random flow cookie (httpOnly; `SameSite=Lax`, `None` for Apple's `POST`) whose hash is in the flow. A callback without it is refused, so nobody can log a victim into the attacker's account (login CSRF).
- **The ID token is checked** like any token: signature (the provider's published keys), issuer, audience, expiry, nonce.
- **Back to the frontend:** `redirect` must be a path (`/projects`), joined to `UB_APP_URL`; anything else is ignored (no open redirect).
- **Cookie mode (browsers):** the callback sets the session cookie, as login does.
- **Token mode (mobile, other clients):** the callback adds `?login_code=…` (single use, 60 seconds); the client exchanges it with `POST /auth/providers/exchange` for the session token. Tokens never go in a URL.
- **Errors** go back to the frontend too: `UB_APP_URL/login?error=<code>`, with `cancelled`, `account_exists`, `email_required`, `identity_in_use`, `provider_error`.

## Finding or creating the user

On the callback, in one transaction:

1. **The identity is known** `(issuer, subject)`: that user. Their email and name are updated if they changed at the provider (only when the provider says the email is verified).
2. **Unknown identity, and a user has the same email:** see [Linking](#linking-accounts).
3. **Unknown identity, no such user:** a new user, with the identity.
   - The provider says the email is verified: the user starts verified.
   - It doesn't (Facebook): the user starts unverified and gets the verification email, as after signup ([authentication.md](authentication.md#email-verification-and-password-reset)). With `UB_AUTH_REQUIRE_VERIFIED_EMAIL=true`, no session before it is confirmed.
   - **No email at all** (refused by the user, or a phone-only Facebook account): refused with `email_required`. Every user has an email, so email features work for all.

## Linking accounts

**Automatic, only with a verified email.** An unknown identity whose email matches an existing user is linked to that user only when the provider vouches for the email (Google, Microsoft, Apple, GitHub's verified emails, any OpenID Connect provider with `email_verified: true`). Otherwise it is refused with `account_exists` ("log in with your password, then connect Facebook in your settings"): someone could otherwise create a Facebook account with another person's email and take over their account here.

**From the settings, while logged in:**

| Endpoint | |
|---|---|
| `GET /auth/identities` | The user's ways to log in: `[{ id, provider, email, createdAt }]`, and whether they have a password |
| `POST /auth/providers/<provider>/link` | Answers `{ url }`: the frontend goes there; the callback adds the identity to the logged-in user. Already linked to another user: `identity_in_use` |
| `DELETE /auth/identities/<id>` | Removes one. **Never the last way to log in** (`409 last_login_method`) |

A user with no password can set one with the existing forgot-password flow, which proves they read the email.

## Endpoints

| Endpoint | |
|---|---|
| `GET /auth/providers` | `{ password: true, providers: [{ id: "google", name: "Google" }, …] }`: the buttons to show |
| `GET /auth/providers/<provider>/login?redirect=…` | Starts the flow |
| `GET` or `POST /auth/providers/<provider>/callback` | Ends it (`POST`: Apple) |
| `POST /auth/providers/exchange` | `{ code }` → `{ token, user }` (token mode) |
| `GET /auth/identities`, `POST …/link`, `DELETE /auth/identities/<id>` | [Linking](#linking-accounts) |
| `GET /auth/me` | Adds `name` |

All open, except the linking ones (login required). Rate-limited like login.

## The client

```ts
const { password, providers } = await client.auth.providers();
client.auth.loginWith('google', { redirect: '/projects' }); // leaves the page
// Back on the app: in token mode, the client sees ?login_code=, exchanges it and removes it from the URL.
await client.auth.identities();
await client.auth.link('github');            // leaves the page, comes back linked
await client.auth.unlink(identityId);
```

The demo's login page shows a button per provider that is on.

## Database: framework migration V9

| Change | Purpose |
|---|---|
| `ub_auth.identities (id, user_id → users ON DELETE CASCADE, provider, issuer, subject, email, created_at, last_login_at)`, unique `(issuer, subject)` | The ways to log in other than a password. GitHub and Facebook get a fixed issuer (`https://github.com`, `https://www.facebook.com`) |
| `ub_auth.login_flows (state_hash, browser_hash, provider, verifier, nonce, redirect, link_user_id, code_hash, expires_at)` | Flows in progress, and the one-time codes of token mode; old rows removed by the cleanup job |
| `ub_auth.users.password_hash` nullable | Users without a password |
| `ub_auth.users.name` (text, nullable) | The name from the provider |

A new migration, not an edit: V1–V8 are released ([migrations.md](migrations.md#the-frameworks-sql)). The same migration carries what [external mode](external-auth.md#database-framework-migration-v9) needs.

## Tests

Real providers can't log in from CI. So:

- **Integration tests (both backends):** a **fake provider**, a small OpenID Connect server inside the tests (discovery, keys, authorize, token), plus fake GitHub and Facebook APIs. They cover: a new user (verified, unverified, no email), the known identity, automatic linking only with a verified email, `account_exists`, linking from the settings and `identity_in_use`, never removing the last way, the flow cookie (missing, other browser), expired and reused states, bad ID tokens (signature, audience, nonce), the `redirect` rule, token mode's code (once, 60 seconds), `UB_AUTH_PASSWORD_LOGIN=false`.
- **E2E (CI):** Keycloak, the same container as [external mode](external-auth.md#development-and-tests), set up as the generic OpenID Connect provider: a Playwright test signs up through its login page, logs out, logs in again, links it to a password account, both backends.
- **Before a release, by hand:** Google, Facebook, Apple, Microsoft and GitHub with real test apps (a checklist in [development-and-testing.md](development-and-testing.md)). Their settings never go into the repository.

## Libraries

- **Node:** `jose` (ID tokens, key sets, Apple's client secret); `fetch` for the rest.
- **Java:** Nimbus JOSE + JWT (already a Spring Security dependency); Spring's `RestClient`. Not Spring Security's OAuth login: it brings its own sessions, and both backends follow one specification.
- **Client:** nothing new (the flow is redirects and one `POST`).

## Build order

1. Migration V9; the generic OpenID Connect provider and the flow, in both backends, against the fake provider.
2. Finding, creating and linking users; the identity endpoints.
3. Google, Microsoft and Apple presets; GitHub and Facebook adapters.
4. The client and the demo's buttons; Keycloak in Compose and the E2E test.
5. Docs: this page becomes the guide; the manual checklist.

Then [passwordless login](passwordless.md#build-order), [two-factor](two-factor.md#build-order), and [external mode](external-auth.md#build-order), which reuses the token checks, the identities and the Keycloak setup.

## Later

- A SQL hook when a user signs up (`private.on_signup(user_id, provider)`), for example to create a profile.
- The provider's picture (`picture`) and other profile fields: today the project asks the user, or reads them at signup through the hook.
- Native mobile sign-in (Google's and Apple's SDKs give an ID token directly: `POST /auth/providers/<provider>/token` would accept it).
