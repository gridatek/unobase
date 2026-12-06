# External authentication (Keycloak)

> Status: **design, not built yet**. For review before building.

See also: [authentication.md](authentication.md) (the default mode) · [social-login.md](social-login.md) (Google, Facebook…: shares the users model) · [database-structure.md](database-structure.md) · [realtime.md](realtime.md) · [client.md](client.md)

## The need

A company builds several internal apps with Unobase. Its employees must use **one account for all of them**: log in once and be in every app, and be locked out of all of them when their account is disabled. Each app keeps its own database (one database per project, see [migrations.md](migrations.md)).

## The decision

The accounts live in **one identity provider, Keycloak**, not in the apps. An app set to `UB_AUTH_MODE=external` has no logins of its own: it trusts the access tokens Keycloak signs.

```text
Keycloak (one for the company)           realm "company": users, groups, passwords, 2FA
   │  signs access tokens
   ├── client "shop"      ←  shop app      (its own database)
   ├── client "hr"        ←  hr app        (its own database)
   └── client "finance"   ←  finance app   (its own database)
```

| `UB_AUTH_MODE` | Who has the accounts | Used for |
|---|---|---|
| `default` | The app itself: `ub_auth`, email and password ([authentication.md](authentication.md)) | A public app, a single app |
| `external` | Keycloak (any OpenID Connect provider, tested with Keycloak) | Apps that share their users |

Single sign-on comes from Keycloak's own session: the second app sends the user to Keycloak, which knows them already and sends them straight back.

**Rejected:**
- **A login flow run by the backend** (redirect, callback, then a Unobase session): more code in both backends, and logging out of one app wouldn't log out of the others.
- **One database shared by the apps for their users:** two connections per app, no foreign keys to users, every app down when it is down.
- **A Unobase "accounts" app** built by us: it would be our own Keycloak, with its security work (2FA, lockout, password policies) to redo. Keycloak is free and already does it.
- **No `ub_auth` at all in external mode:** the framework's SQL is the same for every app ([migrations.md](migrations.md#the-frameworks-sql)), and the users table is still needed (below). Unused tables cost nothing.

## How a request is authenticated

1. The **frontend** logs in with Keycloak directly (`oidc-client-ts`, through the Unobase client): authorization code with PKCE, as a public client. It gets an access token (short-lived: 5 minutes) and refreshes it in the background.
2. It calls the backend with `Authorization: Bearer <access token>`, as token-mode clients do today.
3. The **backend** checks the token without asking Keycloak: its signature with Keycloak's public keys (from the issuer's discovery document, cached and reloaded when an unknown key id appears), the issuer, the audience (`UB_AUTH_AUDIENCE`), the expiry (a few seconds of clock skew allowed).
4. Then, as in default mode: the request runs as `authenticated` with `app.user_id` set to the user's id, so RLS, `ub_auth.user_id()` and everything built on them work unchanged ([authentication.md](authentication.md#passing-the-user-to-postgresql)). No token: `anon`.

Nothing is stored per request, and no Unobase session exists in this mode: the token is the session.

## The users table: a local copy

`ub_auth.users` stays, as a **copy** of the users who used the app, so the project's SQL keeps working:

- project tables reference users (`owner_id REFERENCES ub_auth.users`);
- jobs belong to a user ([jobs.md](jobs.md)), `ub_email.send_to_user` finds the address ([email.md](email.md));
- SQL can list and join users ("who owns this project?").

It uses the same model as [social login](social-login.md#one-account-several-ways-to-log-in): **a user, and the identities they log in with**. A Keycloak user is a `ub_auth.users` row with one `ub_auth.identities` row (`provider = 'external'`, `issuer`, `subject` = the token's `sub`).

| Column | From the token |
|---|---|
| `users.id` | The app's own UUID, made when the user first calls the app. Not Keycloak's id: `sub` can be any string, so any OpenID Connect provider works |
| `users.email`, `users.email_verified_at` | `email`, `email_verified` |
| `users.name` | `name` |
| `users.password_hash` | Null |
| `identities.issuer`, `identities.subject` | `iss`, `sub`: how the user is found again |

- **Filled in when the user first calls the app**, and updated when the token's email or name differ from the copy.
- **No database lookup per request:** each backend instance keeps `(issuer, sub) → user id` and the last email and name in memory (bounded, least recently used out). A known user with unchanged details costs nothing; the database is read or written only on a miss or a change.
- **The same person has a different user id in each app** (each app has its own database). Apps that need to talk about the same person use the email, or the Keycloak id in `identities.subject`.
- **Never deleted automatically**: a user disabled in Keycloak can't get tokens anymore, and their rows keep their history. Deleting is the project's choice.

## Roles

Roles come **from the token**, read on every request: `UB_AUTH_ROLES_CLAIM` names where (`realm_access.roles` for Keycloak realm roles, or `groups`). `ub_auth.has_role('admin')` and `ub_auth.roles()` read them from the request's settings, so functions and policies are the same in both modes ([authentication.md](authentication.md#roles)).

- `ub_auth.user_roles` is unused in external mode; `ub_auth.grant_role` and `revoke_role` raise an error saying roles are managed in Keycloak.
- A role change applies at the next token (within 5 minutes).

## Endpoints

| Endpoint | External mode |
|---|---|
| `GET /auth/config` (new, both modes) | What the frontend needs: `{ "mode": "external", "issuer": "…", "clientId": "…" }` or `{ "mode": "default" }` |
| `GET /auth/me` | The user from the token (and the local copy): `id`, `email`, `name`, `emailVerified`, `roles` |
| Signup, login, logout, refresh, verify-email, forgot/reset-password, resend-verification | **404**: Keycloak does all of these |
| `/rpc/**`, storage, realtime, custom endpoints | Unchanged, with the Bearer token |

Custom endpoints get the user the same way (`c.get('user')` in Node, the authenticated principal in Java).

## Realtime with short tokens

- **Events (SSE):** the stream is checked when it opens and closes when its token expires; the client reopens it with the fresh token and resumes from `Last-Event-ID`, so nothing is lost.
- **Live channels (WebSocket):** after `{"type": "auth", "token": "…"}`, the client sends `auth` again with each refreshed token; without one before expiry, the socket closes with `4401` (as at logout). Channels and presence are kept across a renewed token.

## Logging out

`client.auth.logout()` ends the Keycloak session (its logout page, then back to the app): the user is logged out of **every** app. Tokens already issued stay valid until they expire (5 minutes at most): the price of not storing sessions.

## Settings

| Variable | Example | Default |
|---|---|---|
| `UB_AUTH_MODE` | `external` | `default` |
| `UB_AUTH_ISSUER` | `https://login.company.com/realms/company` | Required in external mode |
| `UB_AUTH_AUDIENCE` | `shop-api` | Required in external mode: tokens made for another app are refused |
| `UB_AUTH_CLIENT_ID` | `shop` (the frontend's public client, given to it by `/auth/config`) | Required in external mode |
| `UB_AUTH_ROLES_CLAIM` | `realm_access.roles` | None: no roles |

The backend refuses to start in external mode without them, or when the issuer can't be reached at startup (named in the error). `UB_AUTH_REQUIRE_VERIFIED_EMAIL` and the default mode's settings are ignored, with a warning.

**In Keycloak, per app:** a public client (`shop`) with the app's URL as redirect URI, and an audience mapper adding `shop-api` to its access tokens. The guide gives the steps, and the demo realm has a working example.

## The client

```ts
const client = createClient({ url, auth: 'external' }); // reads /auth/config
await client.auth.login();          // to Keycloak and back (the current page by default)
client.auth.user;                   // from /auth/me
await client.auth.logout();         // logs out of Keycloak: every app
```

The client keeps the token in memory, refreshes it before it expires, sends it with every call, and renews it on realtime connections. Calls and `client.realtime` don't change.

## Database: framework migration V9

The same migration as social login ([social-login.md](social-login.md#database-framework-migration-v9)): `ub_auth.identities`, `password_hash` nullable, `name`. External mode adds:

| Change | Purpose |
|---|---|
| `ub_auth.roles()` and `has_role()` read the request's roles in external mode | Same SQL in both modes |

A new migration, not an edit: V1–V8 are released ([migrations.md](migrations.md#the-frameworks-sql)).

## Development and tests

- **Compose:** a `keycloak` service (port `…07`), in the profile `external-auth`. It imports a demo realm: clients `demo` and `demo-two` (a second app, for single sign-on), users `alice` (role `admin`) and `bob`, known passwords. `unobase up --external-auth` starts it.
- **Demo:** runs in either mode; in external mode the login page is Keycloak's.
- **Integration tests (both backends):** tokens signed by a test key served as a fake issuer (valid, expired, wrong audience, wrong issuer, unknown key, roles claim), the users copy (created, updated, unchanged), the endpoints that answer 404.
- **E2E (CI):** a real Keycloak in Compose; a Playwright test logs in through Keycloak's page, calls the API and a live channel, opens the second app without logging in again, logs out and is logged out of both. Both backends.
- **`unobase create`:** the settings in `.env.example`, commented out.

## Libraries

- **Node:** `jose` (token checks, key sets).
- **Java:** Nimbus JOSE + JWT, already a Spring Security dependency. Not Spring's resource-server auto-configuration: the checks, the users copy and the roles must behave the same in both backends, so they follow one specification, like the rest.
- **Client:** `oidc-client-ts`, loaded only in external mode.

## Build order

After [social login](social-login.md#build-order), which brings migration V9, the identities, the token checks and Keycloak in Compose:

1. External mode's token checks and the users copy, in both backends, with integration tests.
2. `/auth/config`, the endpoints off in external mode, roles from the token.
3. Realtime with renewed tokens.
4. The client (`auth: 'external'`).
5. The demo realm's second app, the E2E tests.
6. The CLI template; this page becomes the guide (status: built).

## Later

- Back-channel logout (Keycloak tells the apps to cut a user's tokens at once), if 5 minutes is too long.
- Mobile apps: the same flow, with the platform's browser.

Other OpenID Connect providers (Entra ID, Google Workspace) already work: the user is found by `(issuer, sub)`, whatever `sub` looks like. Google and Facebook for public apps are [social login](social-login.md), in default mode.
