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
| `auth.password-login` | `false`: no email and password (signup, login and the password endpoints answer 404); needs a provider, or [email login](passwordless.md) |
| `backend.url` | The API's public URL: `frontend.url`'s when the frontend forwards `/api` to the backend |

Each provider's redirect address is `backend.url` + `/api/auth/callback/<id>` (e.g. `https://api.example.com/api/auth/callback/google`), registered once in its console.

## The login flow

```ts
await authClient.signIn.social({ provider: 'google', callbackURL: '/projects', errorCallbackURL: '/login' });
```

The browser leaves the page, and comes back logged in. The backend runs the flow (the app owns the accounts: the provider's tokens never reach the frontend; they are stored encrypted with `auth.secret`):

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
   │ ◀── 302 <frontend.url>/projects ─────────── │  (session cookie)
```

- **Bound to the browser that started it:** the state cookie. A callback without it is refused, so nobody can log a victim into the attacker's account (login CSRF).
- **Checked:** state (single use, 10 minutes), PKCE, the ID token's signature, issuer, audience, expiry and nonce.
- **Back to the frontend:** a path (`/projects`) is a page of `frontend.url`; an address must be the app's (`frontend.url`, `cors-origins`), or the login is refused (no open redirect).
- **Errors** come back to `errorCallbackURL` (default `/login`) as `?error=<code>`: `access_denied` (cancelled at the provider), `account_not_linked` (see below), `email_not_found`, and Better Auth's others (`state_mismatch`, `invalid_code`, …).

### Without cookies: a mobile app

A client that keeps a token instead of the cookie opens this address in a browser:

```text
GET /api/auth/providers/google/login?redirect=/projects
```

The login ends at `frontend.url/projects?login_code=…`: a one-time code (single use, 1 minute), and no session left in that browser. The client exchanges it for its token, which never goes in a URL:

```ts
const { session } = await client.post<{ session: { token: string } }>('/api/auth/one-time-token/verify', { token: code });
client.token = session.token;
```

`redirect` is a path; anything else gives `/`. A native sign-in (Google's or Apple's own dialog on the phone) sends its `idToken` to `signIn.social` instead.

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

### No email address

TikTok, Roblox, X, WeChat and Reddit may give no address. The user is created with a made-up one that receives nothing (`…@tiktok.placeholder.invalid`), not verified. Ask them for theirs: `authClient.changeEmail({ newEmail })` ([account.md](account.md#the-email-address)).

## Linking accounts

**Automatic only when both emails are verified:** the provider vouches for the email (Google, Microsoft, Apple, GitHub's verified emails, an OpenID Connect provider with `email_verified: true`), **and** the existing user confirmed theirs. Otherwise: `account_not_linked` ("log in with your password, then link Facebook in your settings").

- Without the first rule, someone could create a Facebook account with another person's email and take over their account here.
- Without the second, someone could sign up here with another person's email and a password, never confirm it, and keep a way in once the real owner logs in with Google.

**The other way round,** someone who made the account at a provider with another person's email loses it when the owner logs in by code or resets the password ([authentication.md](authentication.md#email-verification-and-password-reset)).

**From the settings, while logged in:**

```ts
const { data: accounts } = await authClient.listAccounts(); // [{ id, providerId: 'credential' (the password) | 'google' | …, createdAt }]
await authClient.linkSocial({ provider: 'github', callbackURL: '/settings' }); // leaves the page, comes back linked
await authClient.unlinkAccount({ accountId: accounts[1].id });
```

- The provider's email must be the user's; an account linked to another user is refused (`account_already_linked_to_different_user`).
- **Never the last way to log in:** removing it is refused (`FAILED_TO_UNLINK_LAST_ACCOUNT`).

A user with no password can set one with the forgot-password flow, which proves they read the email.

## The buttons to show

```ts
const config = await client.authConfig(); // { mode: 'default', password: true, providers: [{ id: 'google', name: 'Google' }], … }
```

## The demo

- **The login page** shows a button per provider that is on ("Continue with Keycloak"), and the email and password form unless `auth.password-login: false`. An error coming back from a provider (`?error=`) is shown in words.
- **"Ways to log in"**, when logged in: the password and the linked providers, a "Link" button for each other provider, "Unlink" (never the last one).
- **Keycloak** (`unobase compose --profile keycloak up -d`, port `…07`, admin console `admin` / `admin`): the realm `unobase/keycloak/demo-realm.json`, client `demo`, user `alice` / `alice-password`. Turn it on in the demo's `unobase/unobase.yaml` (the `auth.providers.oidc` section). Browsers and the backend reach it at `localhost:10107`, its issuer, which is `auth.providers.oidc.issuer`.

## Tests

Real providers can't log in from CI. So:

- **Integration tests** (`social.it.ts`): a **fake OpenID Connect provider** inside the tests (`fake-oidc.ts`: discovery, keys, authorize, token, userinfo), set up as the `oidc` provider. They cover a new user (verified, unverified, no email), the known account, linking only with both emails verified, a password reset on an address never confirmed, cancelling, the state cookie (another browser), the trusted callback addresses, a login without cookies and its code (once), linking from the settings, never removing the last way, `auth.password-login: false`.
- **E2E (CI):** Keycloak as the `oidc` provider (`tests/ui/social.spec.ts`; users created through Keycloak's admin API, `E2E_KEYCLOAK_URL`): sign up through its login page, log out, log in again; link it to a password account and unlink it; an unconfirmed password account with the same email not linked.
- **Before a release, by hand:** Google, Facebook, Apple, Microsoft and GitHub with real test apps. Their settings never go into the repository.

## Later

- A SQL hook when a user signs up (`ub.on_signup(user_id, provider)`), for example to create a profile.
- The provider's picture (`image` is stored) shown by the demo.
