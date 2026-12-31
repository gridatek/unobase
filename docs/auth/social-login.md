# Social login (Google, Facebook, …)

> Status: **built**, on [Better Auth](better-auth.md): the backend, the client, the demo's buttons, and Keycloak in Compose for the E2E tests.

See also: [authentication.md](authentication.md) (email and password) · [better-auth.md](better-auth.md) (what it is built on) · [external-auth.md](external-auth.md) (company accounts in Keycloak) · [client.md](../get-started/client.md)

## The need

A public app lets people sign up and log in with Google, Facebook, Apple, Microsoft or GitHub, as well as (or instead of) an email and a password. One person can use several of them on one account.

This is the **default mode**: the app owns its accounts. Internal apps that share the company's accounts use [external mode](external-auth.md); there, Keycloak itself can offer "Log in with Google" (identity brokering).

## One account, several ways to log in

```text
ub.users      id (the app's own UUID), email, name, email_verified
ub.accounts   user_id → ub.users, provider_id ('credential' for the password, 'google', 'oidc', …), account_id (the user's id there)
```

- **A password is one way to log in** (`provider_id = 'credential'`), a provider another. A user can have a password, Google, both, or Google and GitHub.
- **Everything after login is unchanged:** a Unobase session (cookie or Bearer token), RLS, `ub.user_id()`, roles, project tables referencing `ub.users`.
- A user is found again by `(provider_id, account_id)`, never by email: an email can change, or belong to someone else at another provider.
- No new table: these are Better Auth's tables, created by framework migration V1. The login flows in progress are rows of `ub.verifications`.

## Providers

| Provider | Id | Notes |
|---|---|---|
| **Google** | `google` | Verified email in the ID token; the account chooser is always shown |
| **Microsoft** | `microsoft` | Personal and work accounts (`auth.providers.microsoft.tenant`, e.g. `common`). Often doesn't say that the address is verified, work accounts above all (see [Linking](#linking-accounts)) |
| **Apple** | `apple` | Sends the user back by `POST`; its client secret is a JWT the backend signs with the app's Apple key at start (valid 150 days: restart at least that often); the name comes only on the first login; the email may be a relay address (`…@privaterelay.appleid.com`) |
| **GitHub** | `github` | No ID token: the user from GitHub's API, with the email they show on their profile, else their primary one |
| **Facebook** | `facebook` | No ID token; gives no "verified" flag (see [Linking](#linking-accounts)) |
| **Any OpenID Connect provider** | `oidc` | `auth.providers.oidc.*`: found from its issuer's discovery document (Keycloak, Auth0, Okta, …) |
| Amazon Cognito | `cognito` | Also `auth.providers.cognito.domain`, `region` and `user-pool-id` |
| GitLab | `gitlab` | `auth.providers.gitlab.issuer`: your own GitLab; not written, gitlab.com |
| PayPal | `paypal` | Also `auth.providers.paypal.environment`: `sandbox` or `live` |
| Salesforce | `salesforce` | Also `auth.providers.salesforce.environment`: `sandbox` or `production` |
| TikTok | `tiktok` | `client-id` is TikTok's "client key" |
| X | `twitter` | |
| Atlassian, Cloudflare, Discord, Dropbox, Figma, Hugging Face, Kakao, Kick, LINE, Linear, LinkedIn, Naver, Notion, Paybin, Polar, Railway, Reddit, Roblox, Slack, Spotify, Twitch, Vercel, VK, WeChat, Zoom | `atlassian`, `cloudflare`, `discord`, `dropbox`, `figma`, `huggingface`, `kakao`, `kick`, `line`, `linear`, `linkedin`, `naver`, `notion`, `paybin`, `polar`, `railway`, `reddit`, `roblox`, `slack`, `spotify`, `twitch`, `vercel`, `vk`, `wechat`, `zoom` | |

These are Better Auth's providers. The tests log in with copies of Google, Microsoft, Apple, GitHub and Facebook, and the real ones are tried by hand before a release; for the others, the tests check only that a login starts at the right address ([Tests](#tests)).

A provider is on when its settings are set; the backend refuses to start when some are missing, and names them.

| Setting | |
|---|---|
| `auth.providers.<id>.client-id`, `client-secret` | From the provider's console, e.g. `auth.providers.google.client-id` |
| `auth.providers.microsoft.tenant` | `common`, `consumers`, `organizations` or a tenant id |
| `auth.providers.apple.client-id`, `team-id`, `key-id`, `private-key` | The Services ID, and the key (the `.p8` file's PEM; `\n` for line breaks) that signs the client secret |
| `auth.providers.apple.bundle-id` | Optional: your iPhone app's, for [Apple's own dialog](#googles-and-apples-own-dialogs) in it |
| `auth.providers.oidc.issuer`, `client-id`, `client-secret`, `name` | `name`: the button's label, e.g. `Single sign-on` |
| `auth.password-login` | `false`: no email and password (signup, login, and resetting or changing a password answer 404); needs a provider, or [email login](passwordless.md) |
| `auth.require-verified-email` | `true`: for the providers too, [no session before the address is confirmed](#an-address-not-confirmed) |
| The backend's `url` | The API's public URL: the frontend's when it forwards `/api` to the backend |

Each provider's redirect address is the backend's `url` + `/api/auth/callback/<id>` (e.g. `https://api.example.com/api/auth/callback/google`), registered once in its console.

## The login flow

```ts
await authClient.signIn.social({ provider: 'google', callbackURL: '/projects', errorCallbackURL: '/login' });
```

The browser leaves the page, and comes back logged in. The backend runs the flow, and keeps the provider's tokens: the access and refresh tokens encrypted with `auth.secret`, the ID token as it is. The user's own pages can ask for the access token, to call the provider's API (`authClient.getAccessToken`).

```text
browser                                    backend                                Google
   │  POST /api/auth/sign-in/social { provider, callbackURL }
   │ ─────────────────────────────────────▶ │  saves the flow, sets the state cookie
   │ ◀───── { url } ─────────────────────── │
   │  ──────────────────────────────────────────────────────────────────────────▶ │  log in, agree
   │  GET /api/auth/callback/google?code=…&state=…                                    │
   │ ─────────────────────────────────────▶ │  checks state + cookie, exchanges the code (PKCE),
   │                                        │  checks the ID token, finds or creates the user,
   │                                        │  opens a session
   │ ◀── 302 <the frontend>/projects ─────────── │  (session cookie)
```

- **Bound to the browser that started it:** the state cookie. A callback without it is refused, so nobody can log a victim into the attacker's account (login CSRF).
- **Checked:** state (single use, 10 minutes, the time a user has at the provider), PKCE, the ID token's signature, issuer, audience, expiry and nonce.
- **Back to the frontend:** a path (`/projects`) is a page of the frontend (with several, [the app that asks](../features/email.md#a-different-email-for-each-app), by its name); an address must be one of your frontends', or the login is refused (no open redirect).
- **Errors** come back to `errorCallbackURL` (default `/login`, of the app that asks) as `?error=<code>`: `access_denied` (cancelled at the provider), `account_not_linked` and `unable_to_link_account` ([Linking](#linking-accounts)), `email_not_found`, `email_not_verified` ([below](#an-address-not-confirmed)), `state_mismatch` (too long, or another browser), `BANNED_USER`, `SIGNUP_NOT_ALLOWED` ([your rule](authentication.md#who-may-sign-up)), and Better Auth's others (`invalid_code`, …).

### Without cookies: a mobile app

A client that keeps a token instead of the cookie makes a random `state`, keeps it, and opens this address in a browser:

```text
GET /api/auth/providers/google/login?redirect=/projects&state=Zk3…
```

The login ends at `<the frontend>/projects?login_code=…&state=Zk3…` (with several frontends, the [`main`](../get-started/configuration.md#the-apps) one): a one-time code (single use, 1 minute). **Check that `state` is the one you kept:** another one means that someone else started this login, to put your user in their account. Then exchange the code for the session, whose token never goes in a URL:

```ts
import { oneTimeTokenClient } from 'better-auth/client/plugins';

const authClient = createAuthClient({ ...client.authOptions, plugins: [oneTimeTokenClient()] });
await authClient.oneTimeToken.verify({ token: code }); // logged in: client.token is the session's
```

Without the client: `POST /api/auth/one-time-token/verify` `{token}`, and the token is its answer's `set-auth-token` header, as for [every login](authentication.md#endpoints-and-sessions).

- `redirect` is a path; anything else gives `/`.
- That browser gets no session. The one it has already stays as it is.
- An error comes back to `/login?error=<code>`, as above. `oauth_provider_not_found`: the OpenID Connect provider doesn't answer.

**Linking a provider** to the logged-in user: ask for the provider's page with the token, and open it through the backend, in the browser that will come back:

```ts
const { data } = await authClient.linkSocial({ provider: 'github', callbackURL: '/settings', disableRedirect: true });
openInBrowser(`${backendUrl}/api/auth/providers/github/link?url=${encodeURIComponent(data.url)}`);
```

The user's own address must be confirmed (`email_not_verified`): else someone who signed up with your user's address could send them such a link, and get their GitHub account linked to theirs.

### Google's and Apple's own dialogs

On a phone, they give the app an ID token. It logs in with it, without a browser:

```ts
await authClient.signIn.social({ provider: 'apple', idToken: { token, nonce } });
```

- **Apple:** the token is made for the app's bundle id: write it in `auth.providers.apple.bundle-id`.
- **Google:** the token must be made for the web client: give `auth.providers.google.client-id` to Google's library as its server's client id (`serverClientId`).

### Logging out

Better Auth logs out of the provider too, when it has an address for that (Keycloak and most OpenID Connect servers; not Google or GitHub): `signOut()` sends the browser there. Choose:

```ts
await authClient.signOut({ callbackURL: '/' });         // there, then back here: register this address at the provider
await authClient.signOut({ disableRedirect: true });    // out of this app only
```

## Finding or creating the user

1. **The provider account is known** `(provider_id, account_id)`: that user.
2. **Unknown, and a user has the same email:** see [Linking](#linking-accounts).
3. **Unknown, no such user:** a new user, with the account.
   - The provider says the email is verified: the user starts verified.
   - It doesn't (Facebook): the user starts unverified and gets the verification email, as after signup ([authentication.md](authentication.md#email-verification-and-password-reset)).
   - **No email at all:** refused with `email_not_found`, but for the providers below.

### An address not confirmed

By default the user is logged in, and the app decides what they may do ([authentication.md](authentication.md#email-verification-and-password-reset)). With `auth.require-verified-email: true`, there is no session: the login comes back with `?error=email_not_verified`, and an email with a link to confirm the address left. Each login sends another one, one a minute at most. Once it is confirmed, the provider logs in.

The providers that give [no address](#no-email-address) can't be used with it: there is nothing to confirm.

### No email address

TikTok, Roblox, X, WeChat and Reddit may give no address. The user is created with a made-up one that receives nothing (`…@tiktok.placeholder.invalid`), not verified. Ask them for theirs: `authClient.changeEmail({ newEmail })` ([account.md](account.md#the-email-address)).

## Linking accounts

**Automatic only when both emails are verified:** the provider vouches for the email (Google, Microsoft, Apple, GitHub's verified emails, an OpenID Connect provider with `email_verified: true`), **and** the existing user confirmed theirs. Otherwise: `account_not_linked`.

- **The user never confirmed their address:** once they do, the provider's next login links it.
- **The provider doesn't vouch for the address:** it can't be linked at all, not from the settings either (`unable_to_link_account`). Facebook and TikTok never do, Microsoft's work accounts rarely; nor do, from their code in Better Auth, Atlassian, Cloudflare, Figma, Kick, LINE, Linear, Naver, Notion, Railway, Roblox, Spotify, VK and WeChat. They open the accounts they made.

Why both:

- Without the first rule, someone could create a Facebook account with another person's email and take over their account here.
- Without the second, someone could sign up here with another person's email and a password, never confirm it, and keep a way in once the real owner logs in with Google.

**The other way round,** someone who made the account at a provider with another person's email loses it when the owner logs in by code or resets the password ([authentication.md](authentication.md#email-verification-and-password-reset)). With providers that don't vouch for the address, keep one of the two on: without them, the owner can't take it back.

**The user is told by email** of a provider linked to their account, by a login or from the settings (kind `provider_linked` in the [hook](authentication.md#email-texts)).

**From the settings, while logged in:**

```ts
const { data: accounts } = await authClient.listAccounts(); // [{ id, providerId: 'credential' (the password) | 'google' | …, createdAt }]
await authClient.linkSocial({ provider: 'github', callbackURL: '/settings' }); // leaves the page, comes back linked
await authClient.unlinkAccount({ accountId: accounts[1].id });
```

- The provider's email must be the user's (`email_does_not_match`), and the provider must vouch for it; an account linked to another user is refused (`account_already_linked_to_different_user`).
- **Unlinking needs a recent login** (less than a day old, `403 SESSION_NOT_FRESH`): ask the user to log out and in again.
- **Never the last way to log in:** removing it is refused (`FAILED_TO_UNLINK_LAST_ACCOUNT`), a [passkey](passwordless.md#passkeys) too. What counts is what works: a password only with `auth.password-login`, a provider or passkeys that are on, a code by email at a confirmed address.

A user with no password can set one with the forgot-password flow, which proves they read the email.

## The buttons to show

```ts
const config = await client.authConfig(); // { mode: 'default', password: true, providers: [{ id: 'google', name: 'Google' }], … }
```

## The demo

- **The login page** shows a button per provider that is on ("Continue with Keycloak"), and the email and password form unless `auth.password-login: false`. An error coming back from a provider (`?error=`) is shown in words.
- **"Ways to log in"**, when logged in: the password and the linked providers, a "Link" button for each other provider, "Unlink".
- **Keycloak** (`unobase compose --profile keycloak up -d`, port `…07`, admin console `admin` / `admin`): the realm `unobase/keycloak/demo-realm.json`, client `demo`, user `alice` / `alice-password`. Turn it on in the demo's `unobase/unobase.yaml` (the `auth.providers.oidc` section). Browsers and the backend reach it at `localhost:10107`, its issuer, which is `auth.providers.oidc.issuer`.

## Tests

Real providers can't log in from CI. So:

- **Integration tests** (`social.it.ts`): a **fake OpenID Connect provider** inside the tests (`fake-oidc.ts`: discovery, keys, authorize, token, userinfo), set up as the `oidc` provider. They cover a new user (verified, unverified, no email), the known account, linking only with both emails verified, a password reset on an address never confirmed, cancelling, the state cookie (another browser), the trusted callback addresses, a login without cookies, its code (once) and its state, linking without cookies, linking from the settings and its email, the same login sent twice at once, never removing the last way, `auth.require-verified-email` and `auth.password-login: false`.
- **The same file, with copies of Google, GitHub, Apple, Microsoft and Facebook** (`known-providers.ts`): those of [`emulate`](https://github.com/vercel-labs/emulate), and Facebook's, which it doesn't have, written with it. The backend calls the real addresses, which the tests take to the copies, so Better Auth's own code for each provider runs. They cover a new user who comes back, whether the address is confirmed, linked or not to an account that has it, an address hidden or missing, and Google's and Apple's own dialogs.
- **E2E (CI):** Keycloak as the `oidc` provider (`tests/ui/social.spec.ts`; users created through Keycloak's admin API, `E2E_KEYCLOAK_URL`): sign up through its login page, log out, log in again; link it to a password account and unlink it; an unconfirmed password account with the same email not linked. The Angular and React examples: their buttons and settings, with a provider the browser is told of.
- **Before a release, by hand:** Google, Facebook, Apple, Microsoft and GitHub with real test apps: a copy can't tell that they still answer the same, nor that the settings in their consoles are right. Those never go into the repository.

## Later

- A SQL hook when a user signs up (`ub.on_signup(user_id, provider)`), for example to create a profile.
- The provider's picture (`image` is stored) shown by the demo.
