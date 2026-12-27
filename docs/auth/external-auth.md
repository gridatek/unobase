# External authentication (Keycloak)

> Status: **built**: external mode. Tested with Keycloak and with a Unobase app as the login server ([login-server.md](login-server.md)); any OpenID Connect provider works.

See also: [authentication.md](authentication.md) (the default mode) · [social-login.md](social-login.md) (Google, Facebook…: shares the users model) · [realtime.md](../features/realtime.md) · [client.md](../get-started/client.md)

## The need

A company builds several internal apps with Unobase. Its employees must use **one account for all of them**: log in once and be in every app, and be locked out of all of them when their account is disabled. Each app keeps its own database (one database per project, see [migrations.md](../database/migrations.md)).

## The decision

The accounts live in **one login server**, Keycloak or one of the company's Unobase apps ([login-server.md](login-server.md)), not in the apps. An app set to `auth.mode: external` has no logins of its own: it trusts the access tokens the login server signs.

```text
Keycloak (one for the company)           realm "company": users, groups, passwords, 2FA
   │  signs access tokens
   ├── client "shop"      ←  shop app      (its own database)
   ├── client "hr"        ←  hr app        (its own database)
   └── client "finance"   ←  finance app   (its own database)
```

| `auth.mode` | Who has the accounts | Used for |
|---|---|---|
| `default` | The app itself: its users are in `ub`, on Better Auth ([authentication.md](authentication.md)) | A public app, a single app |
| `external` | A login server: Keycloak, or any OpenID Connect provider | Apps that share their users |

Single sign-on comes from the login server's own session: the second app sends the user there, it knows them already and sends them straight back.

**Rejected:**
- **A login flow run by the backend** (redirect, callback, then a Unobase session): more code in the backend, and logging out of one app wouldn't log out of the others.
- **One database shared by the apps for their users:** two connections per app, no foreign keys to users, every app down when it is down.
- **No auth tables at all in external mode:** the framework's SQL is the same for every app, and the users table is still needed (below).

## How a request is authenticated

1. The **frontend** logs in at the login server, through the client (`auth: 'external'`): the authorization code flow with PKCE, as a public client. It gets an access token (Keycloak: 5 minutes) and refreshes it before it expires.
2. It calls the backend with `Authorization: Bearer <access token>`.
3. The **backend** checks the token without asking the login server (`framework/packages/auth/src/external.ts`, with `jose`): its signature with the server's public keys (from its discovery document, cached, fetched again when a token names an unknown key), the issuer, the audience (`auth.external.audience`), the expiry (5 seconds of clock difference allowed). Only key pairs are accepted (RS, PS, ES, EdDSA), never a shared secret.
4. Then, as in default mode: the request runs with `app.user_id` set, so RLS, `ub.user_id()` and everything built on them work unchanged. No token: an anonymous visitor. A token the backend refuses (expired, invalid, for another app, of an ended session): **401** `unauthorized`, so the client knows to log in again ([authentication.md](authentication.md#a-refused-token)).

Nothing is stored per request, and no Unobase session exists in this mode: the token is the session.

## The users table: a local copy

`ub.users` keeps a **copy** of the users who used the app, so the project's SQL works as in default mode: project tables reference users, jobs belong to a user ([jobs.md](../features/jobs.md)), `ub.send_email_to_user` finds the address ([email.md](../features/email.md)), SQL can list and join users.

It uses the model of [social login](social-login.md#one-account-several-ways-to-log-in): **a user, and the accounts they log in with**. A login server's user is a `ub.users` row with one `ub.accounts` row: `provider_id = 'external'`, `account_id` = the token's `sub`.

| Column | From the token |
|---|---|
| `id` of `ub.users` | The app's own UUID, made when the user first calls the app. Not the login server's id: `sub` can be any string |
| `email`, `email_verified`, `name` of `ub.users` | `email` (lowercased), `email_verified`, `name` |
| `account_id` of `ub.accounts` | `sub`: how the user is found again |

- **Made when the user first calls the app**, and updated when the token's email, name or verification differ from the copy.
- **One small query per request** reads the copy, with the user's role here. It is written only for a new user or a change.
- **A token without `email`** is refused (401): a user needs an address. Keycloak puts it in with the `email` scope (the client asks for it).
- **An address the login server gave to another account** (the first one was deleted, or changed its address): the new account is a new user here, with nothing of the first one's. The first one keeps their rows, with a made-up address that receives nothing (`…@external.placeholder.invalid`) until they come back with another.
- **An address of a user who isn't the login server's** (made by your SQL, or in default mode): `409 email_taken`.
- **The same person has a different user id in each app** (each app has its own database). Apps that need to talk about the same person use the email, or the login server's id, `ub.accounts.account_id`.
- **Never deleted automatically**: a user disabled at the login server can't get tokens anymore, and their rows keep their history.

## Roles

**The app's own, in `ub.users.role`** of its copy of the user, as in default mode: given with `ub.grant_role` or the [admin's routes](../features/admin.md#the-admin-api), once the user has logged in here; a new user has `user`. They are read on each request, so a change applies at once ([authentication.md](authentication.md#roles)). With a [Unobase login server](login-server.md#roles), always these.

**Or from the token**, when the login server has the roles: `auth.external.roles-claim` names where, as a dotted path (`realm_access.roles` for Keycloak's realm roles, `groups`, `resource_access.shop.roles`). The backend passes them to SQL for the transaction (`app.roles`, a JSON array), and `ub.has_role('admin')` and `ub.roles()` read them: functions and policies are the same. Then:

- `ub.users.role` is not used: a role given with `ub.grant_role` changes nothing, and the admin's route refuses to give one (409).
- A role change applies at the next token (within 5 minutes).
- **Project routes** pass the request's roles to SQL with `ub.db.transaction(work)`, as `/api/rpc` does.
- **Jobs** run as their user without a token: the token's roles aren't there.

In both:

- `client.external.user()` shows the roles; `ub.hasRoleOrThrow('admin')` checks them.
- Bans are not used ([admin.md](../features/admin.md#the-users)): ban the user at the login server.
- `ub.two_factor()` is false: two-factor is the login server's ([two-factor.md](two-factor.md)).

## Endpoints

| Endpoint | External mode |
|---|---|
| `GET /api/auth/config` (both modes) | What the frontend needs: `{ "mode": "external", "issuer", "clientId", "audience", "scope" }`, or `{ "mode": "default", … }` |
| `GET /api/auth/get-session` | `{ user, session }`, as in the default mode: the user from the token (and its copy), `id`, `email`, `emailVerified`, `roles`; `null` without a token |
| `POST /api/auth/backchannel-logout` | The login server says one of its sessions ended ([below](#logging-out)): `200`, or `400 invalid_request` for anything but a valid logout token |
| Every other `/api/auth/*` (signup, login, logout, passwords, email login, passkeys, two-factor, providers…) | **404**: the login server does these |
| `/api/rpc/**`, storage, realtime, custom endpoints | Unchanged, with the Bearer token |

## Realtime with short tokens

- **The client sends each new token** on the open connection (`{"type": "auth", "token": "…"}`): the backend answers `{"type": "authenticated"}`, and the app stays in its channels. A token of another user closes it with `4401`.
- **Without a new token,** the check after expiry, every 30 seconds, closes it with `4401`. The client comes back with its next token, and gets what was saved meanwhile.
- **The login server away when a token expires:** the connection stops (`channel.onError`, `unauthorized`), and opens again by itself with the next token.

## Logging out

`client.external.logout()` forgets the tokens and ends the login server's session (its logout page, then back to the app): the user is logged out of **every** app. The app's other tabs are logged out at once. Another app open in a tab notices at its next token refresh, or at once on its next page load (the client checks the login server's session then). Tokens already issued stay valid until they expire (5 minutes at most): the price of not storing sessions.

**Back-channel logout: at once.** When the login server knows the app's `/api/auth/backchannel-logout`, it posts there a **logout token** when one of its sessions ends (OpenID Connect Back-Channel Logout 1.0):

- The backend checks it: signed by the login server (its keys), issuer, audience one of the app's clients (`auth.external.client-id`, `auth.external.other-client-ids`), at most 10 minutes old, the logout event, a session (`sid`) or a user (`sub`), no `nonce`.
- It keeps the session in `ub.ended_sessions` for a day (longer than any access token lives), and every instance hears of it (NOTIFY): from then on, tokens with that `sid` get **401** on every call, and the session's realtime connections close. The client then tries its refresh token: refused, or answered with a token that no longer has a `sid` (a [Unobase login server](login-server.md#logging-out)), it calls `client.onLoggedOut` ([client.md](../get-started/client.md)). A token naming only the user ends every token of that user issued before it.
- A new instance reads the ended sessions at startup.
- **A Unobase login server:** `register_client(…, backchannel_logout_uri => 'https://shop-api.example.com/api/auth/backchannel-logout')` ([login-server.md](login-server.md#logging-out)).
- **Keycloak:** the client's "Backchannel logout URL" (Settings → Logout settings), with "Backchannel logout session required" on, so the token names the session.

## Settings

| Setting | Example | Required |
|---|---|---|
| `auth.mode` | `external` | Yes, in both modes |
| `auth.external.issuer` | `https://login.company.com/realms/company` | In external mode: where the backend reads the discovery document. The tokens' issuer is the document's `issuer` (with Keycloak in Docker, the backend reads `http://keycloak:8080/realms/…` and the tokens say `http://localhost:…/realms/…`). Keys the document gives under that issuer are read under `auth.external.issuer` |
| `auth.external.audience` | `shop-api` | In external mode: tokens made for another app are refused |
| `auth.external.client-id` | `shop` (the frontend's public client, given to it by `/api/auth/config`) | In external mode |
| `auth.external.other-client-ids` | `[shop-admin]` | No: the app's other clients at the login server, such as its admin page's. Their users' [back-channel logout](#logging-out) comes to this backend too |
| `auth.external.roles-claim` | `realm_access.roles` | No: not written, the app's own roles, in `ub.users.role` |
| `auth.external.scope` | `openid email profile offline_access` (a Unobase login server: refresh tokens) | In external mode: given to the frontend by `/api/auth/config`; must include `openid`, and `email` for the address the copy needs. Keycloak: `openid email profile` |

- The backend refuses to start in external mode without them, or when the discovery document can't be read (named in the error). These settings without `auth.mode: external` are an error too.
- `auth.secret` isn't needed. Default mode's settings (`auth.passkeys.enabled`, `auth.providers.oidc.*`, …) are ignored, with a warning in the log.

**At the login server, per app:** a public client (`shop`) with the app's URL as redirect URI (`https://shop.company.com/*`), its origin as web origin (for the token requests from the browser), the same URL as post-logout redirect URI, PKCE S256, and an **audience mapper** adding `shop-api` to its access tokens. The demo's realm (`projects/demo/unobase/keycloak/demo-realm.json`, clients `demo-web` and `demo-two`) is a working example.

## The client

```ts
const client = createClient({ auth: 'external' });  // the login server from GET /api/auth/config
await client.external.login();         // to the login server and back (to this page, or { redirect: '/projects' })
await client.external.user();          // the user, once back; null when not logged in
await client.external.loginError();    // why the last login failed: { code, message }, or null
await client.external.logout();        // logs out of the login server: every app
```

- The login request asks for `auth.external.scope` and, when `auth.external.audience` is an absolute URI, sends it as `resource` (RFC 8707): a Unobase login server makes the access token for that API. A plain name such as Keycloak's `demo-api` isn't sent (Keycloak refuses it as a resource).
- On the page the login server sends the browser back to (`redirectUri`, default the app's root), the client finishes the login by itself (the code, the PKCE verifier) and goes back to the page that called `login()`. Calls made meanwhile wait for it.
- **`loginError()`**, on that page: `access_denied` when the user refused, the login server's own code when it refused the login (`invalid_grant`: its code was over, for example), `login_failed` when it didn't answer. Whoever was logged in before still is.
- **The app's tabs share one login** (the tokens are in `localStorage`): a new tab is logged in, and logging out of one logs out of all. The others call `client.onLoggedOut`, also when another user logs in: from then on, the tab's calls are that user's, so don't leave the page of the one before. Show the login, or ask who is there:

  ```ts
  client.onLoggedOut(async () => {
    const user = await client.external.user(); // null, or who logged in in another tab
    show(user);
  });
  ```

- **A call stays its user's:** refused (401), it is sent again with their new token, once. When another user logged in meanwhile, in another tab, it fails with the 401 instead: it is never sent as them.
- The access token is refreshed 30 seconds before it expires, by one tab for all. A page load checks the login server's session with a refresh. A login server that can't be reached, or has too many requests (`429`), logs nobody out: the client tries again.
- `clientId`: a frontend with its own client at the login server (the demo's second app). `token`: an access token got elsewhere (a script), used as is.
- Calls, storage and `client.realtime` don't change. Better Auth's client has nothing to do here: `client.external` replaces it. It is `null` in the other modes, and TypeScript knows it is there with `auth: 'external'` written in the options.

In the demo, `main.ts` reads `/api/auth/config` before starting, and the app shows a "Log in" button instead of the forms. A frontend's `config.json` may name its own client: `authClientId` ([deployment.md](../deploy/README.md)).

## Development and tests

- **Compose:** the `keycloak` service (port `…07`, profile `keycloak`) imports the demo realm: clients `demo-web` and `demo-two`, the `admin` realm role, users `alice` (an admin) and `bob`, passwords `alice-password` and `bob-password`. Turn external mode on with the `auth` lines of the demo's `unobase/unobase-local.yaml` (commented out: `mode: external`, `external:`). CI also serves the same frontend as a second app, with the client `demo-two`, at port `…08`.
- **Integration tests** (`framework/packages/auth/test/external.it.ts`): tokens signed by the tests' fake login server (`fake-oidc.ts`): valid, expired, not yet valid, another audience, another issuer, an unknown key, HS256, no email, no `sub`; the users copy (made, updated, the same); the token's roles in SQL, and the app's own; the endpoints answering 404; no start without the login server; a realtime connection taking a new token.
- **E2E** (CI job "external mode", `projects/demo/e2e/tests/external`, `E2E_AUTH_MODE=external`): a real Keycloak; log in through its page, the API, roles and a channel with its token, a reload; the second app without logging in again; logging out of one app logs out of the other.

## Later

- Mobile apps: the same flow, with the platform's browser.
