# Social login (Google, Facebook, …)

> Status: **built** ([Better Auth](better-auth.md) step 2): the backend, the client, the demo's buttons, and Keycloak in Compose for the E2E tests.

See also: [authentication.md](authentication.md) (email and password) · [better-auth.md](better-auth.md) (what it is built on) · [external-auth.md](external-auth.md) (company accounts in Keycloak) · [client.md](../get-started/client.md)

## The need

A public app lets people sign up and log in with Google, Facebook, Apple, Microsoft or GitHub, as well as (or instead of) an email and a password. One person can use several of them on one account.

This is the **default mode**: the app owns its accounts. Internal apps that share the company's accounts use [external mode](external-auth.md); there, Keycloak itself can offer "Log in with Google" (identity brokering).

## One account, several ways to log in

```text
ub.users      id (the app's own UUID), email, name, email_verified
ub.accounts   user_id → users, provider_id ('credential' for the password, 'google', 'oidc', …), account_id (the user's id there)
```

- **A password is one way to log in** (`provider_id = 'credential'`), a provider another. A user can have a password, Google, both, or Google and GitHub.
- **Everything after login is unchanged:** a Unobase session (cookie or Bearer token), RLS, `ub.user_id()`, roles, project tables referencing `ub.users`.
- A user is found again by `(provider_id, account_id)`, never by email: an email can change, or belong to someone else at another provider.
- No new table: these are Better Auth's tables, created by framework migration V1. The login flows in progress are rows of `ub.verifications`.

## Providers

| Provider | Id | Notes |
|---|---|---|
| **Google** | `google` | Verified email in the ID token; the account chooser is always shown |
| **Microsoft** | `microsoft` | Personal and work accounts (`auth.providers.microsoft.tenant`, e.g. `common`) |
| **Apple** | `apple` | Sends the user back by `POST`; its client secret is a JWT the backend signs with the app's Apple key at start (valid 150 days: restart at least that often); the name comes only on the first login; the email may be a relay address (`…@privaterelay.appleid.com`) |
| **GitHub** | `github` | No ID token: the user and their verified primary email from GitHub's API |
| **Facebook** | `facebook` | No ID token; gives no "verified" flag (see [Linking](#linking-accounts)) |
| **Any OpenID Connect provider** | `oidc` | `auth.providers.oidc.*`: found from its issuer's discovery document (Keycloak, Auth0, Okta, …) |
| Amazon Cognito | `cognito` | Also `auth.providers.cognito.domain`, `region` and `user-pool-id` |
| GitLab | `gitlab` | `auth.providers.gitlab.issuer`: your own GitLab; not written, gitlab.com |
| PayPal | `paypal` | Also `auth.providers.paypal.environment`: `sandbox` or `live` |
| Salesforce | `salesforce` | Also `auth.providers.salesforce.environment`: `sandbox` or `production` |
| TikTok | `tiktok` | `client-id` is TikTok's "client key" |
| X | `twitter` | |
| Atlassian, Cloudflare, Discord, Dropbox, Figma, Hugging Face, Kakao, Kick, LINE, Linear, LinkedIn, Naver, Notion, Paybin, Polar, Railway, Reddit, Roblox, Slack, Spotify, Twitch, Vercel, VK, WeChat, Zoom | `atlassian`, `cloudflare`, `discord`, `dropbox`, `figma`, `huggingface`, `kakao`, `kick`, `line`, `linear`, `linkedin`, `naver`, `notion`, `paybin`, `polar`, `railway`, `reddit`, `roblox`, `slack`, `spotify`, `twitch`, `vercel`, `vk`, `wechat`, `zoom` | |

These are Better Auth's providers. Google, Microsoft, Apple, GitHub and Facebook are tried by hand before a release; for the others, the tests check only that a login starts at the right address.

A provider is on when its settings are set; the backend refuses to start when some are missing, and names them.

| Setting | |
|---|---|
| `auth.providers.<id>.client-id`, `client-secret` | From the provider's console, e.g. `auth.providers.google.client-id` |
| `auth.providers.microsoft.tenant` | `common`, `consumers`, `organizations` or a tenant id |
| `auth.providers.apple.client-id`, `team-id`, `key-id`, `private-key` | The Services ID, and the key (the `.p8` file's PEM; `\n` for line breaks) that signs the client secret |
| `auth.providers.oidc.issuer`, `client-id`, `client-secret`, `name` | `name`: the button's label, e.g. `Single sign-on` |
| `auth.password-login` | `false`: no email and password (signup, login and the password endpoints answer 404); needs a provider. Default `true` |
| `backend.url` | The API's public URL. Default `frontend.url` (the frontend forwards `/auth` to the backend) |

Each provider's redirect address is `backend.url` + `/auth/callback/<id>` (e.g. `https://api.example.com/auth/callback/google`), registered once in its console.

## The login flow

The backend runs it (the app owns the accounts: the provider's tokens never reach the frontend; they are stored encrypted with `auth.secret`):

```text
browser                                    backend                                Google
   │  GET /auth/providers/google/login?redirect=/projects
   │ ─────────────────────────────────────▶ │  saves the flow, sets the state cookie
   │ ◀───── 302 ─────────────────────────── │
   │  ──────────────────────────────────────────────────────────────────────────▶ │  log in, agree
   │  GET /auth/callback/google?code=…&state=…                                    │
   │ ─────────────────────────────────────▶ │  checks state + cookie, exchanges the code (PKCE),
   │                                        │  checks the ID token, finds or creates the user,
   │                                        │  opens a session
   │ ◀── 302 <frontend.url>/projects ─────────── │  (session cookie; token mode: through /auth/providers/finish)
```

- **Bound to the browser that started it:** the state cookie. A callback without it is refused, so nobody can log a victim into the attacker's account (login CSRF).
- **Checked:** state (single use, 10 minutes), PKCE, the ID token's signature, issuer, audience, expiry and nonce.
- **Back to the frontend:** `redirect` must be a path (`/projects`), joined to `frontend.url`; anything else gives `/` (no open redirect).
- **Cookie mode (browsers):** the callback sets the session cookie.
- **Token mode (mobile, other clients):** `?mode=token`. The callback goes through `/auth/providers/finish`, which turns the session into a one-time code (single use, 1 minute), removes the cookie from that browser, and sends it on to `frontend.url/<redirect>?login_code=…`. The client exchanges it at `POST /auth/one-time-token/verify` for the session token. Tokens never go in a URL.
- **Errors** go back to `frontend.url/login?error=<code>`: `access_denied` (cancelled at the provider), `account_not_linked` (see below), `email_not_found`, `no_session`, and Better Auth's others (`state_mismatch`, `invalid_code`, …).

## Finding or creating the user

1. **The provider account is known** `(provider_id, account_id)`: that user.
2. **Unknown, and a user has the same email:** see [Linking](#linking-accounts).
3. **Unknown, no such user:** a new user, with the account.
   - The provider says the email is verified: the user starts verified.
   - It doesn't (Facebook): the user starts unverified and gets the verification email, as after signup ([authentication.md](authentication.md#email-verification-and-password-reset)).
   - **No email at all:** refused with `email_not_found`, but for the providers below.

### No email address

TikTok, Roblox, X, WeChat and Reddit may give no address. The user is created with a made-up one that receives nothing (`…@tiktok.placeholder.invalid`), not verified. Ask them for theirs: `client.auth.changeEmail({ email })` ([account.md](account.md#the-email-address)).

## Linking accounts

**Automatic only when both emails are verified:** the provider vouches for the email (Google, Microsoft, Apple, GitHub's verified emails, an OpenID Connect provider with `email_verified: true`), **and** the existing user confirmed theirs. Otherwise: `account_not_linked` ("log in with your password, then link Facebook in your settings").

- Without the first rule, someone could create a Facebook account with another person's email and take over their account here.
- Without the second, someone could sign up here with another person's email and a password, never confirm it, and keep a way in once the real owner logs in with Google.

**From the settings, while logged in** (Better Auth's endpoints):

| Endpoint | |
|---|---|
| `GET /auth/list-accounts` | The user's ways to log in: `[{ id, providerId, accountId, createdAt, … }]`; `credential` is the password |
| `POST /auth/link-social` `{ provider, callbackURL }` | Answers `{ url }`: the browser goes there and comes back linked. The provider's email must be the user's; linked to another user: `account_already_linked_to_different_user` |
| `POST /auth/unlink-account` `{ accountId }` | Removes one (`accountId`: its `id` in the list). **Never the last way to log in** (400 `FAILED_TO_UNLINK_LAST_ACCOUNT`) |

A user with no password can set one with the forgot-password flow, which proves they read the email.

## Endpoints

| Endpoint | |
|---|---|
| `GET /auth/providers` | `{ password: true, providers: [{ id: "google", name: "Google" }, …] }`: the buttons to show |
| `GET /auth/providers/<id>/login?redirect=…[&mode=token]` | Starts a login in the browser that opens it |
| `GET` or `POST /auth/callback/<id>` | Ends it (`POST`: Apple) |
| `GET /auth/providers/finish` | Token mode: the session becomes `?login_code=` |
| `POST /auth/one-time-token/verify` `{ token }` | Token mode: the code → `{ session: { token }, user }` |
| `POST /auth/sign-in/social` `{ provider, callbackURL }` | Better Auth's own start (answers `{ url }`); with `idToken`, a native mobile sign-in |
| `GET /auth/list-accounts`, `POST /auth/link-social`, `/auth/unlink-account` | [Linking](#linking-accounts), login required |

Of Better Auth's endpoints, only these are served; the others answer 404.

## The client

```ts
const { password, providers } = await client.auth.providers();
client.auth.loginWith('google', { redirect: '/projects' }); // leaves the page
// Token mode, on the page it came back to:
await client.auth.completeLogin(); // exchanges ?login_code= and removes it from the URL
await client.auth.loginMethods(); // [{ id, provider: 'credential' | 'google' | …, createdAt }]
await client.auth.link('github'); // cookie mode: leaves the page, comes back linked
await client.auth.unlink(method.id); // a method from loginMethods()
```

## The demo

- **The login page** shows a button per provider that is on ("Continue with Keycloak"), and the email and password form unless `auth.password-login: false`. An error coming back from a provider (`?error=`) is shown in words.
- **"Ways to log in"**, when logged in: the password and the linked providers, a "Link" button for each other provider, "Unlink" (never the last one).
- **Keycloak** (`unobase compose --profile keycloak up -d`, port `…07`, admin console `admin` / `admin`): the realm `unobase/keycloak/demo-realm.json`, client `demo`, user `alice` / `alice-password`. Turn it on in the demo's `unobase/unobase.yaml` (the `auth.providers.oidc` section). Browsers and the backend reach it at `localhost:10107`, its issuer, which is `auth.providers.oidc.issuer`.

## Tests

Real providers can't log in from CI. So:

- **Integration tests** (`social.it.ts`): a **fake OpenID Connect provider** inside the tests (`fake-oidc.ts`: discovery, keys, authorize, token, userinfo), set up as the `oidc` provider. They cover a new user (verified, unverified, no email), the known account, linking only with both emails verified, cancelling, the state cookie (another browser), the trusted callback addresses, the `redirect` rule, token mode's code (once), linking from the settings, never removing the last way, Better Auth's other endpoints not served, `auth.password-login: false`.
- **E2E (CI):** Keycloak as the `oidc` provider (`tests/ui/social.spec.ts`; users created through Keycloak's admin API, `E2E_KEYCLOAK_URL`): sign up through its login page, log out, log in again; link it to a password account and unlink it; an unconfirmed password account with the same email not linked.
- **Before a release, by hand:** Google, Facebook, Apple, Microsoft and GitHub with real test apps (a checklist in [development-and-testing.md](../contributing/development-and-testing.md)). Their settings never go into the repository.

## Later

- A SQL hook when a user signs up (`ub.on_signup(user_id, provider)`), for example to create a profile.
- The provider's picture (`image` is stored) shown by the demo.
- Linking in token mode (today: cookie mode, in a browser).
