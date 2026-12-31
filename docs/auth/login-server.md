# A Unobase app as the login server

> Status: **built**, on Better Auth's `@better-auth/oauth-provider` and `jwt` plugins, with a consent page for apps of other companies, and back-channel logout; the example apps `projects/accounts`, `projects/shop`, `projects/helpdesk` and `projects/partner`.

See also: [external-auth.md](external-auth.md) (the other apps' side) · [authentication.md](authentication.md) · [social-login.md](social-login.md) · [two-factor.md](two-factor.md)

## The need

The company's apps share their users ([external-auth.md](external-auth.md)). Their login server can be Keycloak, or **one of the company's Unobase apps**: it keeps the accounts with everything Unobase's own login has (password, a code by email, passkeys, Google and the other providers, two-factor), and signs tokens for the other apps. No other server to run.

```text
login app (auth.login-server: true)     accounts, login page; signs the apps' tokens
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
| `GET /api/auth/.well-known/openid-configuration` | The discovery document. The issuer is the login app's backend's `url` + `/api/auth` |
| `GET /api/auth/oauth2/authorize` | Opened by the browser: a code, or the login page |
| `POST /api/auth/oauth2/token` | The code for tokens; a refresh |
| `GET /api/auth/oauth2/userinfo` · `POST /api/auth/oauth2/revoke` | OpenID Connect's |
| `GET /api/auth/oauth2/end-session` | Logging out (below) |
| `GET /api/auth/jwks` | The public keys the apps check tokens with |
| `/api/auth/oauth2/continue` · `/api/auth/oauth2/public-client` · `/api/auth/oauth2/consent` · `/api/auth/oauth2/get-consents` · `/api/auth/oauth2/delete-consent` | For the login app's own pages, by Better Auth's client: [the login page](#the-login-page), [the consent page](#apps-of-other-companies-the-consent-page) |

The endpoints the apps call from their own origin (discovery, token, userinfo, revoke, keys) answer any origin, without cookies. The SDK requests tokens with cookies omitted. If a browser still attaches a session cookie, the login server ignores it on the token exchange. Authorization and consent still use the login session. Dynamic client registration is off.

## The tokens

| Token | |
|---|---|
| Access token | A JWT signed RS256, **5 minutes** (less with its API's `access_token_seconds`), made for the app's API (`aud`). Claims: `sub` (the user's id at the login app), `sid` (its session there), and what the app asked for: `email` and `email_verified` with the scope `email`, `name` with `profile` |
| ID token | For the app's frontend (logging out with it) |
| Refresh token | With the `offline_access` scope, stored hashed, for 30 days, renewed at each use. Used again within 30 seconds (a page reloaded before it had the answer), it gets the same answer; later, it counts as stolen, and the user is out of that app on all their devices. It outlives the login app's session, as Better Auth has it: the tokens it then gives have no `sid`, and the client [logs its user out](#logging-out) |

- The signing key is made when the login server first starts (under a lock: one key even with several instances; Better Auth alone would make one per request racing at the first token), in `ub.jwks`, the private key encrypted with `auth.secret`. With another secret, the backend doesn't start: put the old one back, or `DELETE FROM ub.jwks` for a new key: the apps get new tokens by themselves.
- An access token is made for an API only when the app asks with `resource` (RFC 8707); without it, Better Auth gives an opaque token the apps can't check. The client sends it when the audience is an absolute URI, as `register_client` requires ([client.md](../get-started/client.md)).
- **No roles in them:** [each app has its own](#roles).
- **Two-factor:** the login app's own (a login waits for its second step). With `auth.two-factor.required-roles`, a user with such a role gets into no app before it: they come to [the login page](#the-login-page), which has them set it up. An app they were logged in to when they got the role keeps them.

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
    access_token_seconds => NULL             -- its API's tokens: 10 to 300 seconds (null: unchanged; back to the default: 300)
);
SELECT ub.disable_client('shop');      -- no more logins; its refresh tokens stop working
```

- A public client (no secret: a frontend can't keep one), PKCE S256 required.
- **`trusted`** (default `true`): the company's own app, which logs users in without asking. `false` for an app of another company: [the consent page](#apps-of-other-companies-the-consent-page).
- **`backchannel_logout_uri`** (default none): the app's backend's `/api/auth/backchannel-logout`, to [cut its tokens at once](#logging-out) when a session ends. Without it, an app keeps a logged-out user until the token expires (5 minutes at most).
- **`access_token_seconds`** (default: unchanged, 5 minutes at first): how long the access tokens for its API (`audience`) last, 10 to 300 seconds. For an app without a back-channel logout, which keeps a logged-out user, or one whose access was taken back, until the token expires: a shorter time, such as 60. The API's, so shared by the clients of one app. Left out, it stays as stored: back to the default with 300.
- Running it again updates the app.
- Redirect URIs are exact. Plain `http:` only on `localhost`, and only in dev mode or `UB_ENV=local`.

## Roles

**Each app gives its own**, as with Better Auth: the app has its own copy of the user, whose `role` is theirs in that app only. An admin of the login app, or of the shop, is an admin nowhere else.

```sql
-- In the shop's database:
SELECT ub.grant_role(id, 'admin') FROM ub.users WHERE email = 'me@example.com';
```

- Or with the app's [admin routes](../features/admin.md#the-admin-api). It applies at once ([authentication.md](authentication.md#roles)).
- The user must have logged in to the app once: that makes their copy. A new one has the role `user`.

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

3. Allowed: remembered (`ub.oauth_consents`), so the page isn't shown again for that app. The app's frontend, on a refusal: `await client.external.loginError()` answers `{ code: 'access_denied', … }`.

The user's list of these apps, and taking access back: `authClient.oauth2.getConsents()` and `authClient.oauth2.deleteConsent({ id })`. Withdrawn, the app asks again at the next login, and its refresh tokens stop working. An app with a back-channel logout URI is told at once: a logout token naming the user, whose tokens it refuses from then on ([logging out](#logging-out)). Any other app keeps its access token until it expires: 5 minutes, or its API's `access_token_seconds`. The company's own apps (trusted) aren't on the list: the user never chose them.

The scopes an app can ask for: `openid`, `profile` (the name), `email`, `offline_access` (staying logged in). Its tokens hold nothing it didn't ask for. An app in external mode needs `email`: it refuses a token without an address.

## Logging out

The app's client opens `/api/auth/oauth2/end-session` with its ID token: the login app's session ends (its cookie with it), and the browser comes back to the app. Logging out on the login app's own page does the same. Without a valid ID token of the session, the login app asks the user first. Every app is logged out:

- **An app with a back-channel logout URI: at once.** The login app sends its backend a logout token (a JWT it signs, OpenID Connect Back-Channel Logout) naming the session; the backend refuses that session's tokens from then on, and closes its realtime connections ([external-auth.md](external-auth.md#logging-out)).
- **Any other app:** at its next refresh, or on its next page load; a token already issued works until it expires (5 minutes at most, or its API's `access_token_seconds`).

In both, it is the app that logs its user out: its refresh token still works, and the new token has no `sid`. Unobase's client does it by itself; an app without it must ([limits.md](../contributing/limits.md#an-apps-refresh-token-outlives-the-logout)).

Limits:

- The login app tells only the apps that have a **refresh token** in that session: Better Auth finds them by their stored tokens, and access tokens (JWTs) aren't stored. Ask for `offline_access` (`auth.external.scope`), as recommended.
- The logout waits for the apps' answers, up to 5 seconds for one that doesn't answer. An app that missed it keeps the user until the token expires.
- **A stolen refresh token goes on after a logout or a new password**, as Better Auth has it ([limits.md](../contributing/limits.md#an-apps-refresh-token-outlives-the-logout), with what stops it).
- Sessions ended by SQL (`DELETE FROM ub.sessions`) tell nobody: only those ended through Better Auth's own calls (logout, end-session).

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
        scope: openid email profile offline_access   # refresh tokens
```

A backend that reaches the login app at another address than browsers (Docker: `http://login-backend:3000/api/auth`) gets its keys there too: the discovery document's `jwks_uri` is under the browsers' issuer, and the app reads it under `auth.external.issuer` instead.

## Limits per address

Logins, signups and the login server's endpoints are counted per browser address, each route apart, and answered `429` over their limit, with the seconds to wait in `X-Retry-After`. The counts are in `ub.rate_limits`, shared by every instance. Your own functions and routes have [theirs](../get-started/backend.md#how-many-calls-rate-limit). Requests a minute per address, each written in `unobase.yaml` when the limits are on (the backend has no value of its own); `unobase init` writes these:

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

- **Users who share an address count together**: an office behind one NAT, a school. Every app refreshes its token every few minutes for each user: 100 users with two apps open each are about 40 token requests a minute from that address, and each page load is one more. Raise the limits for them. Over the limit, Unobase's client keeps its user logged in, and tries again.
- **On or off as written**, whatever `NODE_ENV` (Better Auth's own default would follow it). The local files of `unobase init` and of the examples turn it off: a machine's browsers, and the E2E's, share one address.
- **The browser's address** is the connection's, or behind a proxy the one in the header that the backend's `client-address-header` names. A request without an address in that header (the backend reached without its proxy) counts as its connection's. Without it behind a proxy, every user has the proxy's address and shares one count: ten wrong logins of anyone keep everyone out for a minute. The backend warns in its log, once, when a proxy passes requests on. With it but no proxy, a browser could pick any address. The header for some proxies:

| In front of the backend | `client-address-header` |
|---|---|
| Cloudflare (proxied DNS, a Tunnel, a Worker of the same domain) | `cf-connecting-ip` |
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

It answers `403 two_factor_required` to a user whose role [requires two-factor](two-factor.md#requiring-it) and who hasn't passed it: show its setup, or ask for the code. `authClient.twoFactor.verifyTotp({ code })` then sends the browser back to the app.

`projects/accounts` (`frontend/src/app/app.ts`) does it, and shows "To continue to shop" (`client_id` in the address).

## Development and tests

- **Example apps:** `projects/accounts` is a login server, with its login and consent pages and the user's allowed apps. `projects/shop` and `projects/helpdesk` log in there, and `projects/partner`, an app of another company (not trusted: the consent page). Each runs as its own project, its own Compose stack and database, on its own ports (`102xx` to `105xx`); the apps' backends reach accounts at its local address, and accounts reaches their back-channel logout the same way (the partner has none). accounts' local seeds register the apps and make `admin@accounts.localhost` (password `correct-horse-battery`) an admin of accounts; the shop's makes them an admin there, the helpdesk's an agent and an admin. What building them showed: [limits.md](../contributing/limits.md).
- **Integration tests** (`framework/packages/auth/test/login-server.it.ts`): discovery and keys; the login page; the code, the tokens and their claims; an app in external mode on its own database accepting them, with its own roles and not the login app's; back-channel logout cutting the app's API and its realtime connection at once, and refusing anything but a logout token; an app of another company through the consent page, allowed, listed, withdrawn, and refused; a refresh, and one sent twice; the tokens' claims per scope; a role that requires two-factor; another redirect URI, a wrong PKCE verifier, an API the app isn't registered for; logging out, with the ID token or after asking; `disable_client`; nothing without the setting. `better-auth-schema.it.ts` checks the tables.
- **Limits per address** (`framework/packages/auth/test/rate-limit.it.ts`): each endpoint's limit as a setting, the backend's own logins (whatever the email, the right password too) and signups; counted per the connection's address whatever the browser sends, or behind a proxy per the header it names. And the lock after 10 wrong passwords, per email, and the emails an hour.
- **E2E** (CI job "company apps", `projects/company-e2e`): signing up on accounts for the shop, ordering and the email; the shop's admin adding a product with a picture; an order's status reaching the buyer's page at once; the shop's tabs sharing one login; the partner's admin giving a user a role there; logging out on accounts logging out of the shop and the helpdesk at once; a helpdesk ticket talked live; the partner's consent page refused, allowed, remembered and withdrawn; one login for the dashboards of the shop and the helpdesk, and for the page that lists them (`projects/meta-dashboard`).

## Later

- Choosing scopes on the consent page (allowing `email` but not `profile`): Better Auth's `consent({ accept: true, scope })` takes them, no example page does it.
