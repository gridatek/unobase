# Passwordless login: email link, email code, passkeys

> Status: **built** (2026-12-06): email login ([Better Auth](better-auth.md) step 3) and passkeys (step 4).

See also: [authentication.md](authentication.md) · [social-login.md](social-login.md) · [two-factor.md](two-factor.md) · [email.md](../features/email.md)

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

> **Built** (2026-12-06, [Better Auth](better-auth.md) step 3), on Better Auth's `emailOTP` plugin.

### How it works

1. The user types their email: `POST /auth/email-login { email }`. Always **204**, whether an account exists or not: it reveals nothing.
2. One email, with a **6-digit code** and a **link** to the frontend's `UB_FRONTEND_URL/email-login?email=…&code=…` page. The link carries the same code: one secret, one expiry, one attempt counter.
   - The code is for typing on the device where the user started, when the email is read on another one (a phone).
   - The link's page calls the backend with the code. Never a backend `GET` that logs in: mail scanners that open links can't use it up. (That is why Better Auth's `magicLink` plugin is not used: it logs in on a `GET`.)
3. `POST /auth/email-login/verify { email, code }`: `{ user, token }` and the session cookie, as `/auth/login`. The user's email is confirmed.

### Rules

| Rule | Value |
|---|---|
| Lifetime | 15 minutes, single use; a new email replaces the previous code |
| Attempts | 5 wrong codes and the code is dead (`too_many_attempts`; a new email is needed): 6 digits can't be guessed in 5 tries |
| Emails | At most one a minute per address (as the other auth emails); within the minute, 204 and no email |
| Unknown email | `auth.email-login.signup: true`: the code creates the account, verified, without a password; `false`: no email is sent, still 204 |
| An unconfirmed account | Logging in by code to an account that never confirmed its address **removes its password, its linked providers and its sessions**, then confirms it: whoever set them didn't prove they read the email (someone may have signed up with another person's address). Better Auth's own protection |
| Storage | `ub_auth.verifications`, the code hashed (identifier `sign-in-otp-<email>`) |
| Errors | `400 invalid_code` (wrong, used or replaced), `code_expired`, `too_many_attempts`, `invalid_email`; `404` when email login is off |

With [two-factor](two-factor.md) on for the account, the email code is followed by the second step, as a password: `POST /auth/email-login/verify` answers `{ twoFactorRequired: true, ticket }` instead of the session.

### The email

Sent from SQL, `ub_auth.send_email_login_email(recipient, link, code)`, kind `email_login` in the project's hook ([authentication.md](authentication.md#email-texts)). The hook can take the code: `protected.auth_email(kind text, link text, code text)`; a two-argument hook still works (it gets no code).

### Settings

| Setting | Default |
|---|---|
| `auth.email-login.enabled` | `false` (on: `true`; the demo has it on) |
| `auth.email-login.signup` | `true` |

`GET /auth/providers` says whether it is on: `{ "password": true, "emailLogin": true, "providers": […] }`. With `auth.password-login: false`, email login alone is enough for the backend to start.

## Passkeys

> **Built** (2026-12-06, [Better Auth](better-auth.md) step 4), on Better Auth's `@better-auth/passkey` plugin (which checks with `@simplewebauthn/server`).

### How it works

A passkey is a key pair made by the device (or a password manager, which syncs it): the private key never leaves it, the backend keeps the public key. It is **added to an existing account**, then used to log in.

Each ceremony is two calls. The first gives the **options** for the browser and a **flow**; the second sends the device's answer with the flow. The flow is Better Auth's signed challenge reference, carried in the body rather than a cookie, so token mode and an API on another site work too; the challenge stays in `ub_auth.verifications` (5 minutes, once), so any instance can finish what another started.

**Adding one** (logged in):

1. `POST /auth/passkeys/register/options` → `{ options, flow }`: a challenge, the app, the user (named by their email), the passkeys already there so the device doesn't make two.
2. The client calls `navigator.credentials.create()`; the user confirms with Face ID, a fingerprint or the PIN.
3. `POST /auth/passkeys/register { response, flow, name? }`: the backend checks the challenge, the origin and the app (RP ID), and keeps the public key. **201** with the passkey.

**Logging in** (no email to type):

1. `POST /auth/passkeys/login/options` → `{ options, flow }`.
2. `navigator.credentials.get()`: the device offers the passkeys it has for this app.
3. `POST /auth/passkeys/login { response, flow }`: the backend finds the passkey by its id, checks the signature with its public key, the challenge, the origin, user verification and the counter. `{ user, token }` and the session cookie, as `/auth/login`.

**Signing up:** with the email code (or a password, or a social provider), then the app offers "Add a passkey". A passkey alone proves nothing about an email, so it never creates an account.

### Passkey rules

- **A confirmed email address** is needed to add one (`403 email_not_verified`): otherwise someone who opened an account with another person's address could keep a passkey after the owner takes it back by email login or a password reset.
- **A recent login** (a session less than a day old) is needed to add one (`403 session_not_fresh`): a stolen old session can't add a lasting way in.
- **User verification required** (Face ID, fingerprint or PIN, not just a touch), so a passkey login is worth two factors: [two-factor](two-factor.md) doesn't ask for a code after it, and the session counts as having passed the second step (`ub_auth.two_factor()`). **Discoverable** passkeys (resident keys): the device knows which ones it has, nothing to type.
- **The counter** (where the device keeps one): a value that goes back means a cloned key; the login is refused (`401 invalid_passkey`). Synced passkeys always send 0 and are accepted. No warning email: the library's refusal can't be told apart cleanly from the other failures, and synced passkeys, the common case, have no counter.
- **Several passkeys per user** (phone, laptop, security key); listed, renamed and removed. Removing one is refused if it is the last way to log in (`409 last_login_method`): no other passkey, no password, no linked provider, and email login off. (The other way round, Better Auth never unlinks a user's last password or provider, even when they have passkeys.)
- **A name:** given when adding it, else the password manager or platform that made it, when its AAGUID says (Better Auth's list: "Google Password Manager", "Windows Hello", "1Password"…), else "Passkey".
- **An email to the user** when a passkey is added (kind `passkey_added` in the hook): an attacker with a session can't add one silently.
- **Attestation** (which brand of device made the key) is not asked: none of the apps we target need it, and it makes passkeys from password managers fail.

### The app's identity

A passkey belongs to a domain: the **RP ID**, `auth.passkeys.rp-id`: the host of `frontend.url` (`app.example.com`), or a parent domain (`example.com`) so the passkeys work on every subdomain. Anything else is refused at startup. Accepted origins: `frontend.url`, and the `cors-origins` on the RP ID's domain. **Changing the RP ID later makes every existing passkey useless.**

Locally, `localhost` works (browsers allow passkeys on it without HTTPS).

### Endpoints

| Endpoint | |
|---|---|
| `POST /auth/passkeys/register/options`, `POST /auth/passkeys/register` | Add a passkey (login required) |
| `POST /auth/passkeys/login/options`, `POST /auth/passkeys/login` | Log in |
| `GET /auth/passkeys` | The user's passkeys: `[{ id, name, createdAt, lastUsedAt }]`, oldest first |
| `PATCH /auth/passkeys/<id> { name }`, `DELETE /auth/passkeys/<id>` | Rename (1 to 64 characters), remove; another user's passkey: 404 |

Errors: `invalid_passkey` (400 when adding, 401 when logging in: wrong origin, RP ID or challenge, no user verification, unknown passkey, a counter going back), `invalid_flow` (expired or used), `invalid_name`. All of them answer 404 when passkeys are off. Better Auth's own `/auth/passkey/*` endpoints are not served.

### Settings

| Setting | Default |
|---|---|
| `auth.passkeys.enabled` | `false` (on: `true`; the demo has them on) |
| `auth.passkeys.rp-id` | The host of `frontend.url` |
| `auth.passkeys.rp-name` | The app's name the device shows; default the RP ID |

`GET /auth/providers` says whether they are on: `{ …, "passkeys": true }`.

## The client

```ts
// Email link or code
await client.auth.emailLogin('me@example.com');
await client.auth.verifyEmailLogin({ email: 'me@example.com', code: '123456' }); // typed, or from the link's page

// Passkeys
client.auth.passkeys.supported;                        // false in old browsers and outside a browser: hide the buttons
await client.auth.passkeys.add({ name: 'My phone' });  // logged in
await client.auth.passkeys.login();                    // the device's prompt, then logged in
await client.auth.passkeys.list();
await client.auth.passkeys.rename(id, 'Laptop');
await client.auth.passkeys.remove(id);
```

The client uses the browser's own WebAuthn API with its JSON helpers (`PublicKeyCredential.parseCreationOptionsFromJSON`, `toJSON()`: Chrome 129, Safari 18, Firefox 119), no extra library. A user who cancels the device's prompt gets the browser's `NotAllowedError`.

The demo has "Email me a code" on its login page, the code form, and the `/email-login` page for the link; "Log in with a passkey" next to the providers, and a passkeys list in "Ways to log in" (add, rename, remove).

## Database

In the auth migrations, changed in place (before 1.0, [migrations.md](../database/migrations.md#the-frameworks-sql)):

| Change | Purpose |
|---|---|
| `ub_auth.passkeys (id, user_id → users ON DELETE CASCADE, credential_id unique, public_key, counter, device_type, backed_up, transports, name, aaguid, created_at, last_used_at)` | The users' passkeys: Better Auth's table with our names, plus `last_used_at` |

Passkeys get their own table, not rows of `ub_auth.accounts`: they have their own data (key, counter, name), and several per user. Email login needs no table: its codes are rows of `ub_auth.verifications`.

## Tests

- **Integration:**
  - Email login (`email-login.it.ts`): the code and the link, a new and a known address, wrong code 5 times, expired, reused, a second email replacing the first, the one-a-minute limit, signups off, an unconfirmed account losing its password and sessions, off by default, the three-argument hook.
  - Passkeys (`passkeys.it.ts`), with a **software authenticator** (`soft-authenticator.ts`: a P-256 key making real WebAuthn answers): add, log in, the email, a synced passkey, the counter going back, wrong origin, wrong RP ID, wrong challenge, no user verification, a flow used twice or tampered with, an unknown passkey, the confirmed address and the recent login, rename and remove, another user's passkey, the last way to log in, off by default.
- **E2E:** the email login through Mailpit (`tests/ui/email-login.spec.ts`: the code typed, the link, a wrong code); passkeys with Chromium's **virtual authenticator** (`tests/ui/passkeys.spec.ts`: add one in the demo, log out, log in with it, rename, remove).

## Libraries

- `@better-auth/passkey` (pinned with `better-auth`), which uses `@simplewebauthn/server`.
- **Client:** none (the browser's API).

## Later

- Signing up with a passkey alone, for apps that need no email.
- "Conditional UI": the browser offers passkeys right in the email field's autofill.
