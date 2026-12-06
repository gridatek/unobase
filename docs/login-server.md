# A Unobase app as the login server

> Status: **built** (2026-12-06): step 7 of [better-auth.md](better-auth.md). On Better Auth's `@better-auth/oauth-provider` and `jwt` plugins.

See also: [external-auth.md](external-auth.md) (the other apps' side) · [authentication.md](authentication.md) · [social-login.md](social-login.md) · [two-factor.md](two-factor.md)

## The need

The company's apps share their users ([external-auth.md](external-auth.md)). Their login server can be Keycloak, or **one of the company's Unobase apps**: it keeps the accounts with everything Unobase's own login has (password, a code by email, passkeys, Google and the other providers, two-factor), and signs tokens for the other apps. No other server to run.

```text
login app (UB_AUTH_LOGIN_SERVER=true)    accounts, login page, roles; signs the apps' tokens
   ├── shop app  (UB_AUTH_MODE=external)    its own database
   └── hr app    (UB_AUTH_MODE=external)    its own database
```

The other apps don't know the difference: they run in external mode as with Keycloak, their `UB_AUTH_ISSUER` pointing at the login app.

## How it works

1. The app's frontend sends the user to the login app's `/auth/oauth2/authorize` (authorization code with PKCE, its client and its API as `resource`).
2. Not logged in there: the login app sends the browser to its own frontend's **`/login`** page, with the request in the address (signed). The user logs in there, by any way the login app offers; the page then calls `client.auth.continueLogin()`, which sends the browser back to `/auth/oauth2/authorize`, now logged in.
3. Logged in: back to the app with a code, which its frontend exchanges for tokens at `/auth/oauth2/token`. Already logged in at the login app (another app logged in before): straight back, no page shown. That is single sign-on.
4. The app's backend checks the access token as any external mode token ([external-auth.md](external-auth.md#how-a-request-is-authenticated)).

| Endpoint (under the login app's `/auth`) | |
|---|---|
| `GET /auth/.well-known/openid-configuration` | The discovery document. The issuer is the login app's backend URL (`UB_BACKEND_URL`, else `UB_APP_URL`) + `/auth` |
| `GET /auth/oauth2/authorize` | Opened by the browser: a code, or the login page |
| `POST /auth/oauth2/token` | The code for tokens; a refresh |
| `GET /auth/oauth2/userinfo` · `POST /auth/oauth2/revoke` | OpenID Connect's |
| `GET /auth/oauth2/end-session` | Logging out (below) |
| `GET /auth/jwks` | The public keys the apps check tokens with |

The endpoints the apps call from their own origin (discovery, token, userinfo, revoke, keys) answer any origin, without cookies. Dynamic client registration is off.

## The tokens

| Token | |
|---|---|
| Access token | A JWT signed RS256, **5 minutes**, made for the app's API (`aud`). Claims: `sub` (the user's id at the login app), `email`, `email_verified`, `name`, `roles` (from `ub_auth.user_roles`) |
| ID token | For the app's frontend (logging out with it) |
| Refresh token | With the `offline_access` scope, stored hashed. **Gone with the login app's session**: logging out there, by any way, logs the user out of every app at its next refresh |

- The signing key is made when the login server first starts (under a lock: one key even with several instances; Better Auth alone would make one per request racing at the first token), in `ub_auth.jwks`, the private key encrypted with `UB_AUTH_SECRET`.
- An access token is made for an API only when the app asks with `resource` (RFC 8707); without it, Better Auth gives an opaque token the apps can't check. The client sends it when the audience is an absolute URI, as `register_client` requires ([client.md](client.md)).
- **Roles are company-wide**: the login app's roles go to every app. `UB_AUTH_ROLES_CLAIM=roles` in the apps.
- **Two-factor:** the login app's own (a login waits for its second step). With `UB_AUTH_TWO_FACTOR_REQUIRED_ROLES`, a user with such a role reaches `authorize` only after it.

## Registering an app

From SQL, like roles (a seed, a migration, psql): request roles have no rights on `ub_auth`.

```sql
SELECT ub_auth.register_client(
    'shop',                                  -- client id: UB_AUTH_CLIENT_ID in the shop app
    'Shop',
    ARRAY['https://shop.example.com/'],      -- where the client finishes logins (its redirectUri, default the root)
    ARRAY['https://shop.example.com/'],      -- where logging out comes back to
    'https://shop.example.com/api'           -- its API, an absolute URI: UB_AUTH_AUDIENCE in the shop app
);
SELECT ub_auth.disable_client('shop');      -- no more logins; its refresh tokens stop working
```

- A public client (no secret: a frontend can't keep one), PKCE S256 required, **trusted**: no consent page, every app being the company's own.
- Running it again updates the app (a seed can run on every deploy).
- Redirect URIs are exact. Plain `http:` only on `localhost`, and only in dev mode or `UB_ENV=local`.

## Logging out

The app's client opens `/auth/oauth2/end-session` with its ID token: the login app's session ends (its cookie with it), and the browser comes back to the app. Every app is logged out: at its next refresh, or on its next page load. Logging out on the login app's own page does the same.

## Settings

**The login app:** `UB_AUTH_LOGIN_SERVER=true` (default mode only; the backend refuses it with `UB_AUTH_MODE=external`). Its frontend needs cookie mode on the backend's site: `/auth/oauth2/authorize` reads the session cookie.

**Each app** ([external-auth.md](external-auth.md#settings)):

```bash
UB_AUTH_MODE=external
UB_AUTH_ISSUER=https://login.example.com/auth       # the login app's backend URL + /auth
UB_AUTH_AUDIENCE=https://shop.example.com/api       # as registered
UB_AUTH_CLIENT_ID=shop
UB_AUTH_ROLES_CLAIM=roles
UB_AUTH_SCOPE=openid email profile offline_access    # refresh tokens
```

A backend that reaches the login app at another address than browsers (Docker: `http://login-backend:8080/auth`) gets its keys there too: the discovery document's `jwks_uri` is under the browsers' issuer, and the app reads it under `UB_AUTH_ISSUER` instead.

## The login page

Any login page of the login app's frontend works, with two calls of the client ([client.md](client.md)):

```ts
const request = client.auth.loginRequest();   // { clientId } when an app sent the user here, else null
// … after any login (password, code, passkey, two-factor), or when the page loads logged in:
if (client.auth.continueLogin()) return;       // the browser goes back to the app
```

`loginWith(provider)` comes back to the same page when an app sent the user, so a provider login continues too. The demo's `app.ts` does all of it, and shows "To continue to demo-two".

## Development and tests

- **Compose:** `UB_AUTH_LOGIN_SERVER=true` (`.env.example`) and `--profile full --profile company-app`: the demo is the login server of a second app, with its own backend in external mode (port `…09`) and its own database (`demo_two`), and its frontend (port `…08`). The local seed registers it (`db/seeds/local/R__4_020_company_apps.sql`, client `demo-two`). Log in with `admin@demo.localhost` / `correct-horse-battery` (an admin) or sign up.
- **Integration tests** (`framework/backend-node/test/login-server.it.ts`): discovery and keys; the login page; the code, the tokens and their claims; an app in external mode on its own database accepting them, with the roles; a refresh; another redirect URI, a wrong PKCE verifier, an API the app isn't registered for; logging out ending the refresh tokens; `disable_client`; nothing without the setting. `better-auth-schema.it.ts` checks the tables.
- **E2E** (CI job "login server", `projects/demo/e2e/tests/login-server`, `E2E_AUTH_MODE=login-server`): the second app logging in on the demo's login page, its API, roles and live channel; signing up there; single sign-on from the demo; logging out of the second app logs out of the demo.

## Later

- A consent page, for apps that aren't the company's own.
- Roles per app (a prefix, or a role table per client).
- Back-channel logout (the apps told at once).
