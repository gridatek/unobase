# Passwordless login: email link, email code, passkeys

> Status: **design, not built yet**. For review before building. Built after [social login](social-login.md), whose model it uses: a user, and the ways they log in.

See also: [authentication.md](authentication.md) · [social-login.md](social-login.md) · [two-factor.md](two-factor.md) · [email.md](email.md)

## The need

Logging in without a password: fewer forgotten passwords, nothing to leak or reuse. Two ways, for the **default mode** (in [external mode](external-auth.md) Keycloak offers both itself):

| Way | How | For |
|---|---|---|
| **Email link or code** | Type your email, then click the link or type the 6-digit code you receive | Every user, any device; also a way to sign up |
| **Passkey** | Face ID, fingerprint, the device's PIN or a security key | Users who already have an account; the fastest and safest login |

Each is turned on by a setting, next to the password and the social providers; `GET /auth/providers` lists what is on, so the frontend shows the right buttons:

```json
{ "password": true, "emailLogin": true, "passkeys": true, "providers": [{ "id": "google", "name": "Google" }] }
```

## Email link or code

### How it works

1. The user types their email: `POST /auth/email-login { email, redirect? }`. Always **204**, whether an account exists or not: it reveals nothing.
2. One email, with **both** a link and a code:
   - the link opens the frontend's `/email-login?token=…` page (`UB_APP_URL`), which calls the backend;
   - the code (6 digits) is for typing on the device where the user started, when the email is read on another one (a phone).
3. `POST /auth/email-login/verify` with `{ token }` (the link) or `{ email, code }` (the code): a normal Unobase session (cookie and token, as login), and the user's email is confirmed.

The link opens a frontend page that calls the backend, never a backend `GET` that logs in: mail scanners that open links can't use them up.

### Rules

| Rule | Value |
|---|---|
| Lifetime | 15 minutes, single use; a new email replaces the previous link and code |
| Code attempts | 5 wrong codes and the code is dead (a new email is needed): 6 digits can't be guessed in 5 tries |
| Emails | At most one a minute per address (as the other auth emails); `POST /auth/email-login` is rate-limited per IP too |
| Unknown email | `UB_AUTH_EMAIL_LOGIN_SIGNUP=true` (default): the code creates the account when verified (a signup with no password); `false`: no email is sent, still 204 |
| Storage | `ub_auth.tokens`, as verification and reset: only hashes (the link's token, and the code with the email), kind `email_login` |

With [two-factor](two-factor.md) on, the user is asked for their second step after the email code, as after a password.

### The email

Kind `email_login` in the `private.auth_email(kind, link)` hook ([authentication.md](authentication.md#email-texts)), so a project can change its text. The hook gets one more argument for the code: `private.auth_email(kind text, link text, code text)`; the framework calls the two-argument version when only that one exists, so existing hooks keep working.

### Settings

| Variable | Default |
|---|---|
| `UB_AUTH_EMAIL_LOGIN` | `false` (on: `true`) |
| `UB_AUTH_EMAIL_LOGIN_SIGNUP` | `true` |

## Passkeys

### How it works

A passkey is a key pair made by the device (or a password manager, which syncs it): the private key never leaves it, the backend keeps the public key. It is **added to an existing account**, then used to log in.

**Adding one** (logged in):

1. `POST /auth/passkeys/register/options` → the options for the browser (a challenge, the app, the user, the passkeys already there so the device doesn't make two).
2. The client calls `navigator.credentials.create()`; the user confirms with Face ID or a fingerprint.
3. `POST /auth/passkeys/register { response, name? }`: the backend checks the challenge, the origin and the app (RP ID), and keeps the public key. `name` defaults to the device ("iPhone", "Chrome on Windows"), editable later.

**Logging in** (no email to type):

1. `POST /auth/passkeys/login/options` → a challenge.
2. `navigator.credentials.get()`: the device offers the passkeys it has for this app.
3. `POST /auth/passkeys/login { response }`: the backend finds the passkey by its id, checks the signature with its public key, the challenge, the origin, and the counter. A normal Unobase session.

**Signing up:** with the email code (or a password, or a social provider), then the app offers "Add a passkey". A passkey alone proves nothing about an email, so it never creates an account.

### Passkey rules

- **Challenges** are random, single use, 5 minutes, kept in `ub_auth.login_flows` ([social-login.md](social-login.md#the-login-flow)), so any instance can finish what another started.
- **User verification required** (Face ID, fingerprint or PIN, not just a touch): a passkey login counts as **two factors**, so [two-factor](two-factor.md) doesn't ask for a code after it.
- **The counter** (where the device keeps one): a value that goes back means a cloned key; the login is refused and the user is warned by email. Synced passkeys always send 0 and are accepted.
- **Several passkeys per user** (phone, laptop, security key); listed, renamed and removed from the settings. Removing one is refused if it is the last way to log in ([social-login.md](social-login.md#linking-accounts)).
- **An email to the user** when a passkey is added (kind `passkey_added` in the hook): an attacker with a session can't add one silently.
- **Attestation** (which brand of device made the key) is not asked: none of the apps we target need it, and it makes passkeys from password managers fail.

### The app's identity

A passkey belongs to a domain: the **RP ID**, by default the host of `UB_APP_URL` (`app.example.com`); `UB_AUTH_PASSKEY_RP_ID` can set a parent domain (`example.com`) so the passkeys work on every subdomain. Accepted origins: `UB_APP_URL` and the frontends of `UB_CORS_ORIGINS`. Changing the RP ID later makes every existing passkey useless: the guide says so in bold.

Locally, `localhost` works (browsers allow passkeys on it without HTTPS).

### Endpoints

| Endpoint | |
|---|---|
| `POST /auth/passkeys/register/options`, `POST /auth/passkeys/register` | Add a passkey (login required) |
| `POST /auth/passkeys/login/options`, `POST /auth/passkeys/login` | Log in |
| `GET /auth/passkeys` | The user's passkeys: `[{ id, name, createdAt, lastUsedAt }]` |
| `PATCH /auth/passkeys/<id> { name }`, `DELETE /auth/passkeys/<id>` | Rename, remove |

### Settings

| Variable | Default |
|---|---|
| `UB_AUTH_PASSKEYS` | `false` (on: `true`) |
| `UB_AUTH_PASSKEY_RP_ID` | The host of `UB_APP_URL` |
| `UB_AUTH_PASSKEY_RP_NAME` | The app's name shown by the device (`UB_APP_NAME`, else the project's name) |

## The client

```ts
// Email link or code
await client.auth.emailLogin('me@example.com', { redirect: '/projects' });
await client.auth.verifyEmailLogin({ email: 'me@example.com', code: '123456' }); // or { token } on the link's page

// Passkeys
await client.auth.passkeys.add({ name: 'My phone' });  // logged in
await client.auth.passkeys.login();                    // the device's prompt, then logged in
await client.auth.passkeys.list();
client.auth.passkeys.supported;                        // false in old browsers: hide the button
```

The client uses the browser's own WebAuthn API (with its JSON helpers), no extra library. The demo gets "Email me a link" on its login page and a passkeys section in its settings.

## Database: a new framework migration

| Change | Purpose |
|---|---|
| `ub_auth.passkeys (id, user_id → users ON DELETE CASCADE, credential_id unique, public_key, sign_count, transports, name, created_at, last_used_at)` | The users' passkeys |
| `ub_auth.tokens.kind` accepts `email_login`; a `code_hash` and `attempts` column | The email link and code |

Passkeys get their own table, not rows of `ub_auth.identities`: they have their own data (key, counter, name), and several per user. "The last way to log in" counts the password, the identities and the passkeys.

## Tests

- **Integration (both backends):**
  - Email login: link and code, wrong code 5 times, expired, reused, a second email replacing the first, unknown email with and without signup, the one-a-minute limit, confirmed email, the hook's text.
  - Passkeys: a **software authenticator** in the tests (an ES256 key making real WebAuthn responses): add, log in, wrong origin, wrong RP ID, wrong challenge, reused challenge, counter going back, user verification missing, last way to log in.
- **E2E:** Playwright's **virtual authenticator** (Chromium): add a passkey in the demo's settings, log out, log in with it; the email login through Mailpit (the code and the link), both backends.

## Libraries

- **Node:** `@simplewebauthn/server` (checks registrations and logins).
- **Java:** WebAuthn4J (what Spring Security's passkey support uses), called directly: both backends follow one specification, not Spring's endpoints.
- **Client:** none (the browser's API).

## Build order

1. Email link and code: migration, endpoints, the hook's kind and code argument, both backends, tests.
2. The client and the demo; E2E through Mailpit.
3. Passkeys: migration, endpoints, both backends, the software authenticator tests.
4. The client and the demo's settings; E2E with the virtual authenticator.

## Later

- Signing up with a passkey alone, for apps that need no email.
- "Conditional UI": the browser offers passkeys right in the email field's autofill.
