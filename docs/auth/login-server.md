# A Unobase app as the login server

> Status: **built**: step 7 of [better-auth.md](better-auth.md). On Better Auth's `@better-auth/oauth-provider` and `jwt` plugins, with a consent page for apps of other companies, roles per app, and back-channel logout; the example apps `projects/accounts`, `projects/shop`, `projects/helpdesk` and `projects/partner`.

See also: [external-auth.md](external-auth.md) (the other apps' side) · [authentication.md](authentication.md) · [social-login.md](social-login.md) · [two-factor.md](two-factor.md)

## The need

The company's apps share their users ([external-auth.md](external-auth.md)). Their login server can be Keycloak, or **one of the company's Unobase apps**: it keeps the accounts with everything Unobase's own login has (password, a code by email, passkeys, Google and the other providers, two-factor), and signs tokens for the other apps. No other server to run.

```text
login app (auth.login-server: true)     accounts, login page, roles; signs the apps' tokens
   ├── shop app  (auth.mode: external)     its own database
   └── hr app    (auth.mode: external)     its own database
```

The other apps don't know the difference: they run in external mode as with Keycloak, their `auth.external.issuer` pointing at the login app.

## How it works

1. The app's frontend sends the user to the login app's `/api/auth/oauth2/authorize` (authorization code with PKCE, its client and its API as `resource`).
2. Not logged in there: the login app sends the browser to its own frontend's **`/login`** page, with the request in the address (signed). The user logs in there, by any way the login app offers; Better Auth's client then sends the browser on, back to the app.
3. Logged in: back to the app with a code, which its frontend exchanges for tokens at `/api/auth/oauth2/token`. Already logged in at the login app (another app logged in before): straight back, no page shown. That is single sign-on. An app of another company goes through the [consent page](#apps-of-other-companies-the-consent-page) first, once.
4. The app's backend checks the access token as any external mode token ([external-auth.md](external-auth.md#how-a-request-is-authenticated)).

| Endpoint (under the login app's `/api/auth`) | |
|---|---|
| `GET /api/auth/.well-known/openid-configuration` | The discovery document. The issuer is the login app's backend URL (`backend.url`, else `frontend.url`) + `/api/auth` |
| `GET /api/auth/oauth2/authorize` | Opened by the browser: a code, or the login page |
| `POST /api/auth/oauth2/token` | The code for tokens; a refresh |
| `GET /api/auth/oauth2/userinfo` · `POST /api/auth/oauth2/revoke` | OpenID Connect's |
| `GET /api/auth/oauth2/end-session` | Logging out (below) |
| `GET /api/auth/jwks` | The public keys the apps check tokens with |
| `/api/auth/oauth2/continue` · `/api/auth/oauth2/public-client` · `/api/auth/oauth2/consent` · `/api/auth/oauth2/get-consents` · `/api/auth/oauth2/delete-consent` | For the login app's own pages, by Better Auth's client: [the login page](#the-login-page), [the consent page](#apps-of-other-companies-the-consent-page) |

The endpoints the apps call from their own origin (discovery, token, userinfo, revoke, keys) answer any origin, without cookies. Dynamic client registration is off.

## The tokens

| Token | |
|---|---|
| Access token | A JWT signed RS256, **5 minutes** (less with its API's `access_token_seconds`), made for the app's API (`aud`). Claims: `sub` (the user's id at the login app), `sid` (its session there), `email`, `email_verified`, `name`, `roles` (the user's roles [in that app](#roles-per-app)) |
| ID token | For the app's frontend (logging out with it) |
| Refresh token | With the `offline_access` scope, stored hashed, for 30 days, renewed at each use. It outlives the login app's session, as Better Auth has it: the tokens it then gives have no `sid`, and the client [logs its user out](#logging-out) |

- The signing key is made when the login server first starts (under a lock: one key even with several instances; Better Auth alone would make one per request racing at the first token), in `ub.jwks`, the private key encrypted with `auth.secret`.
- An access token is made for an API only when the app asks with `resource` (RFC 8707); without it, Better Auth gives an opaque token the apps can't check. The client sends it when the audience is an absolute URI, as `register_client` requires ([client.md](../get-started/client.md)).
- **Roles are per app** ([below](#roles-per-app)). `auth.external.roles-claim: roles` in the apps.
- **Two-factor:** the login app's own (a login waits for its second step). With `auth.two-factor.required-roles`, a user with such a role reaches `authorize` only after it.

## Registering an app

From SQL, like roles: requests have no rights on `ub`'s tables. Locally and in staging, a seed (the example's `unobase/db/seeds/local/R__4_020_apps.sql`); in production, where seeds never run, once with psql, or from a migration when the same rows are fine in every environment.

```sql
SELECT ub.register_client(
    'shop',                                  -- client id: auth.external.client-id in the shop app
    'Shop',
    ARRAY['https://shop.example.com/'],      -- where the client finishes logins (its redirectUri, default the root)
    ARRAY['https://shop.example.com/'],      -- where logging out comes back to
    'https://shop.example.com/api',          -- its API, an absolute URI: auth.external.audience in the shop app
    trusted => true,                         -- the company's own app (the default): no consent page
    backchannel_logout_uri => 'https://shop-api.example.com/api/auth/backchannel-logout', -- told at once of a logout
    app => NULL,                             -- whose roles its tokens carry: its own (the default), or an app's
    access_token_seconds => NULL             -- its API's tokens: 10 to 300 seconds (null: unchanged; back to the default: 300)
);
SELECT ub.disable_client('shop');      -- no more logins; its refresh tokens stop working
```

- A public client (no secret: a frontend can't keep one), PKCE S256 required.
- **`trusted`** (default `true`): the company's own app, which logs users in without asking. `false` for an app of another company: [the consent page](#apps-of-other-companies-the-consent-page).
- **`backchannel_logout_uri`** (default none): the app's backend's `/api/auth/backchannel-logout`, to [cut its tokens at once](#logging-out) when a session ends. Without it, an app keeps a logged-out user until the token expires (5 minutes at most).
- **`app`** (default: its own client id): another client of an app carries that app's roles, such as its admin page with a client of its own (`app => 'shop'`, [admin.md](../features/admin.md)); the app is registered first.
- **`access_token_seconds`** (default: unchanged, 5 minutes at first): how long the access tokens for its API (`audience`) last, 10 to 300 seconds. For an app without a back-channel logout, which keeps a logged-out user, or one whose access was taken back, until the token expires: a shorter time, such as 60. The API's, so shared by the clients of one app. Left out, it stays as stored: back to the default with 300.
- Running it again updates the app.
- Redirect URIs are exact. Plain `http:` only on `localhost`, and only in dev mode or `UB_ENV=local`.

## Roles per app

A role is given in one app: the app's tokens carry the user's roles in it, and only those.

```sql
SELECT ub.grant_role(id, 'admin', 'shop') FROM ub.user WHERE email = 'me@example.com';   -- admin in the shop
SELECT ub.revoke_role(id, 'admin', 'shop') FROM ub.user WHERE email = 'me@example.com';
SELECT ub.grant_role(id, 'support') FROM ub.user WHERE email = 'me@example.com';         -- in the login app itself
```

- The third argument is the app's client id; an unknown one is refused. Without it, the role is the login app's own ([authentication.md](authentication.md#roles)) and **never reaches the apps**: an admin of the login app is not an admin everywhere.
- The roles are read when a token is made: a change reaches the app at its next token (5 minutes at most).
- Removing an app (`DELETE FROM ub."oauthClient"`) removes its roles.
- In `ub.user_roles`, with the app's client id; the login app's own roles are in `ub.user.role`.

## Apps of other companies: the consent page

An app registered with `trusted => false` (a partner's site with "Log in with YourCompany") doesn't get the user's data unasked:

1. Once logged in, the login app sends the browser to its frontend's **`/consent`** page, with the request in the address (signed).
2. The page shows which app asks and what for, and the user allows or refuses:

   ```ts
   const query = new URLSearchParams(location.search); // client_id, scope, … signed
   const { data: app } = await authClient.oauth2.publicClient({ query: { client_id: query.get('client_id')! } }); // client_name
   await authClient.oauth2.consent({ accept: true });   // allowed: on to the app, logged in
   await authClient.oauth2.consent({ accept: false });  // refused: back to the app with error=access_denied
   ```

3. Allowed: remembered (`ub."oauthConsent"`), so the page isn't shown again for that app. The app's frontend, on a refusal: `await client.external.loginError()` answers `{ code: 'access_denied', … }`.

The user's list of these apps, and taking access back: `authClient.oauth2.getConsents()` and `authClient.oauth2.deleteConsent({ id })`. Withdrawn, the app asks again at the next login, and its refresh tokens stop working. An app with a back-channel logout URI is told at once: a logout token naming the user, whose tokens it refuses from then on ([logging out](#logging-out)). Any other app keeps its access token until it expires: 5 minutes, or its API's `access_token_seconds`. The company's own apps (trusted) aren't on the list: the user never chose them.

The scopes an app can ask for: `openid`, `profile` (the name), `email`, `offline_access` (staying logged in). Its tokens carry the roles given in it, usually none.

## Logging out

The app's client opens `/api/auth/oauth2/end-session` with its ID token: the login app's session ends (its cookie with it), and the browser comes back to the app. Logging out on the login app's own page does the same. Every app is logged out:

- **An app with a back-channel logout URI: at once.** The login app sends its backend a logout token (a JWT it signs, OpenID Connect Back-Channel Logout) naming the session; the backend refuses that session's tokens from then on, and closes its realtime streams and sockets ([external-auth.md](external-auth.md#logging-out)).
- **Any other app:** at its next refresh, or on its next page load; a token already issued works until it expires (5 minutes at most, or its API's `access_token_seconds`).

In both, it is the app that logs its user out: its refresh token still works, and the new token has no `sid`. Unobase's client does it by itself; an app without it must ([limits.md](../contributing/limits.md#an-apps-refresh-token-outlives-the-logout)).

Limits:

- The login app tells only the apps that have a **refresh token** in that session: Better Auth finds them by their stored tokens, and access tokens (JWTs) aren't stored. Ask for `offline_access` (`auth.external.scope`), as recommended.
- The logout waits for the apps' answers, up to 5 seconds for one that doesn't answer. An app that missed it keeps the user until the token expires.
- Sessions ended by SQL (`DELETE FROM ub.session`) tell nobody: only those ended through Better Auth's own calls (logout, end-session).

## Settings

**The login app:** `auth.login-server: true` (default mode only; the backend refuses it with `auth.mode: external`). Its frontend needs cookie mode on the backend's site: `/api/auth/oauth2/authorize` reads the session cookie.

**Each app** ([external-auth.md](external-auth.md#settings)):

```yaml
    auth:
      mode: external
      external:
        issuer: https://login.example.com/api/auth       # the login app's backend URL + /api/auth
        audience: https://shop.example.com/api       # as registered
        client-id: shop
        roles-claim: roles
        scope: openid email profile offline_access   # refresh tokens
```

A backend that reaches the login app at another address than browsers (Docker: `http://login-backend:3000/api/auth`) gets its keys there too: the discovery document's `jwks_uri` is under the browsers' issuer, and the app reads it under `auth.external.issuer` instead.

## Limits per address

Logins, signups and the login server's endpoints are counted per browser address, each route apart, and answered `429` over their limit, with the seconds to wait in `X-Retry-After`. The counts are in `ub."rateLimit"`, shared by every instance. Requests a minute per address, each written in `unobase.yaml` when the limits are on (the backend has no value of its own); `unobase init` writes these:

| Routes | Setting | `unobase init` writes |
|---|---|---|
| Login attempts: `/api/auth/sign-in/*`, `/api/auth/two-factor/*`, a passkey; the password asked again: `/api/auth/change-password`, `/api/auth/delete-user` | `auth.rate-limit.login` | 10 |
| Accounts made and emails asked: `/api/auth/sign-up/*`, `/api/auth/request-password-reset`, `/api/auth/send-verification-email`, `/api/auth/email-otp/send-verification-otp`, `/api/auth/change-email` | `auth.rate-limit.signup` | 5 |
| `/api/auth/oauth2/authorize`: an app's login | `auth.rate-limit.authorize` | 30 |
| `/api/auth/oauth2/token`: tokens made, and refreshed | `auth.rate-limit.token` | 20 |
| `/api/auth/oauth2/userinfo`: the user, read by an app | `auth.rate-limit.userinfo` | 60 |

```yaml
auth:
  rate-limit:
    enabled: true        # false: on this machine and in tests only (the backend warns elsewhere)
    login: 10            # whatever the email: a password tried on many accounts counts too
    signup: 5
    authorize: 300       # an office of many users behind one address
    token: 200
    userinfo: 60
```

- **Users who share an address count together**: an office behind one NAT, a school. Every app refreshes its token every few minutes for each user: 100 users with two apps open each are about 40 token requests a minute from that address. Raise the limits for them.
- **On or off as written**, whatever `NODE_ENV` (Better Auth's own default would follow it). The local files of `unobase init` and of the examples turn it off: a machine's browsers, and the E2E's, share one address.
- **The browser's address** is the connection's, or behind a proxy the header it names: `backend.client-address-header`. A request without an address in that header (the backend reached without its proxy) counts as its connection's. Without it behind a proxy, every user has the proxy's address and shares one count. With it but no proxy, a browser could pick any address. The header for some proxies:

| In front of the backend | `backend.client-address-header` |
|---|---|
| Cloudflare (proxied DNS, a Tunnel) | `cf-connecting-ip` |
| nginx with `proxy_set_header X-Real-IP $remote_addr;` | `x-real-ip` |
| Fly.io | `fly-client-ip` |
| Caddy (`reverse_proxy`), and most load balancers | `x-forwarded-for`: its last address is the one the proxy added |

Behind two proxies, the header of the one nearest the browser: Cloudflare's `cf-connecting-ip` keeps the browser's address through a load balancer after it, while `x-forwarded-for`'s last address would be Cloudflare's.


## The login page

Any login page of the login app's frontend works, with one plugin of Better Auth's client ([client.md](../get-started/client.md#logging-in-better-auths-client)):

```ts
// plugins: [oauthProviderClient()], from '@better-auth/oauth-provider/client'
const authClient = createAuthClient({ ...client.authOptions, plugins: [oauthProviderClient()] });
```

On a page an app opened, the app's request is in the address (signed), and the plugin sends it with every call: after any login (password, code, passkey, two-factor) or a signup, the browser goes back to the app by itself. A user already logged in when the page opens:

```ts
await authClient.oauth2.continue({ selected: true }); // back to the app
```

`projects/accounts` (`frontend/src/app/app.ts`) does it, and shows "To continue to shop" (`client_id` in the address).

## Development and tests

- **Example apps:** `projects/accounts` is a login server, with its login and consent pages, the user's allowed apps, and an admin page for the users' roles in each app (`unobase/db/functions/R__2_020_admin.sql`, over `ub.grant_role`). `projects/shop` and `projects/helpdesk` log in there, and `projects/partner`, an app of another company (not trusted: the consent page). Each runs as its own project, its own Compose stack and database, on its own ports (`102xx` to `105xx`); the apps' backends reach accounts at its local address, and accounts reaches their back-channel logout the same way (the partner has none). accounts' local seeds register the apps and make `admin@accounts.localhost` (password `correct-horse-battery`) an admin of accounts and the shop, and an agent of the helpdesk. What building them showed: [limits.md](../contributing/limits.md).
- **Integration tests** (`framework/packages/auth/test/login-server.it.ts`): discovery and keys; the login page; the code, the tokens and their claims; an app in external mode on its own database accepting them, with its roles and not the login app's; roles per app granted and revoked; back-channel logout cutting the app's API and its event stream at once, and refusing anything but a logout token; an app of another company through the consent page, allowed, listed, withdrawn, and refused; a refresh; another redirect URI, a wrong PKCE verifier, an API the app isn't registered for; logging out ending the refresh tokens; `disable_client`; nothing without the setting. `better-auth-schema.it.ts` checks the tables.
- **Limits per address** (`framework/packages/auth/test/rate-limit.it.ts`): each endpoint's limit as a setting, the backend's own logins (whatever the email, the right password too) and signups; counted per the connection's address whatever the browser sends, or behind a proxy per the header it names.
- **E2E** (CI job "company apps", `projects/company-e2e`): signing up on accounts for the shop, ordering and the email; the shop's admin adding a product with a picture; an order's status reaching the buyer's page at once; accounts' admin making a user an admin of the shop; logging out on accounts logging out of the shop and the helpdesk at once; a helpdesk ticket talked live; the partner's consent page refused, allowed, remembered and withdrawn.

## Later

- Choosing scopes on the consent page (allowing `email` but not `profile`): Better Auth's `consent({ accept: true, scope })` takes them, no example page does it.
