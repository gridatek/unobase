# Two-factor authentication

> Status: **design, not built yet**. For review before building. Built after [passwordless login](passwordless.md).

See also: [authentication.md](authentication.md) · [passwordless.md](passwordless.md) · [social-login.md](social-login.md)

## The need

A stolen password (or email account) must not be enough. After the first step, the user proves a second thing they have: a code from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, …). Optional for users; an app can require it for some roles (`admin`). Default mode only: in [external mode](external-auth.md), Keycloak does it.

## The second step: authenticator app codes (TOTP)

The standard (RFC 6238) every authenticator app supports: a secret shared once (by QR code), then a 6-digit code that changes every 30 seconds.

- **Recovery codes:** 10 single-use codes, given once when two-factor is turned on, for a lost phone.
- **Passkeys count as two factors** (a device plus a fingerprint or PIN, [passwordless.md](passwordless.md#passkey-rules)): no code is asked after a passkey login.
- **SMS codes:** no (cost, SIM swapping); see [Later](#later).

## Which logins ask for it

| First step | With two-factor on |
|---|---|
| Password | A code is asked |
| Email link or code | A code is asked (the email alone is one factor) |
| Passkey | **Not asked**: already two factors |
| Social login (Google…) | `UB_AUTH_TWO_FACTOR_SOCIAL=skip` (default): not asked, the provider has its own two-factor; `ask`: asked |

## Turning it on

1. `POST /auth/two-factor/setup` (logged in) → `{ secret, otpauthUrl }`. The frontend shows the URL as a QR code, and the secret for typing. Nothing is on yet.
2. The user scans it and types the current code: `POST /auth/two-factor/enable { code }` → `{ recoveryCodes: [10 codes] }`, shown **once**. Two-factor is on.
3. An email tells the user (kind `two_factor_enabled` in the `private.auth_email` hook, [authentication.md](authentication.md#email-texts)).

Other endpoints, logged in:

| Endpoint | |
|---|---|
| `POST /auth/two-factor/disable { code }` | Off (a current code or a recovery code); an email tells the user (`two_factor_disabled`) |
| `POST /auth/two-factor/recovery-codes { code }` | 10 new recovery codes; the old ones stop working |
| `GET /auth/me` | Adds `twoFactor: true/false` |

## Logging in with it

```text
POST /auth/login { email, password }
  → 200 { "twoFactorRequired": true, "ticket": "…" }      no session yet, no cookie
POST /auth/two-factor/verify { ticket, code }             or { ticket, recoveryCode }
  → 200 { token, user }                                   the session, as a normal login
```

- **The ticket** is single use, 5 minutes, at most **5 wrong codes** (then a new login); kept in `ub_auth.login_flows` ([social-login.md](social-login.md#the-login-flow)). It only opens `/auth/two-factor/verify`.
- **A code works once:** the last accepted 30-second step is kept, so a code seen over a shoulder can't be used again. One step before or after is accepted (clocks drift).
- **A recovery code** is used up; the user is warned by email, with how many are left.
- **Social login** with `ask`: the callback sends the browser to `UB_APP_URL/login?two_factor=<ticket>` instead of logging in.
- The same answer for the email code (`POST /auth/email-login/verify`).

## Requiring it

`UB_AUTH_TWO_FACTOR_REQUIRED_ROLES=admin,finance`: a user with one of these roles must use two-factor.

- **Without it set up:** login answers `403 two_factor_setup_required` with a ticket that only opens the setup endpoints; after `enable`, the user is logged in. They can't use the app until it is on.
- **In SQL:** the request knows whether its session passed a second step: **`ub_auth.two_factor()`** is true after a code or a passkey. A function or a policy can require it, for example only for one action:

  ```sql
  IF NOT ub_auth.two_factor() THEN
      RAISE EXCEPTION 'This action needs two-factor authentication' USING ERRCODE = '42501';
  END IF;
  ```

  The backend sets it per request from the session (`app.two_factor`, as `app.user_id`, [authentication.md](authentication.md#what-the-framework-sets-on-each-request)).

## Lost phone

- **A recovery code**, then the user turns two-factor off and on again with the new phone.
- **No recovery code left:** an administrator, in SQL: `SELECT ub_auth.disable_two_factor(id) FROM ub_auth.users WHERE email = '…'` (like `grant_role`: SQL only, never an endpoint). The user is told by email.
- **A password reset doesn't turn it off:** after the reset, logging in still asks for the code. Otherwise anyone with the user's email account would get in.

## Storage and secrets

| Data | Stored as |
|---|---|
| The TOTP secret | **Encrypted** (AES-256-GCM) with `UB_AUTH_ENCRYPTION_KEY`: the backend must read it to check codes, so it can't be a hash; a database leak alone gives nothing |
| Recovery codes | Hashed (SHA-256), as the other tokens |
| The last accepted step | A number, for the single-use rule |

- `UB_AUTH_ENCRYPTION_KEY`: 32 random bytes (base64), required when two-factor is on; the backend refuses to start without it, and the CLI puts a fresh one in a new project's `.env`. **Losing it turns off every user's two-factor in practice** (codes can't be checked): the guide says to keep it with the database's backups. Changing it: a second key (`UB_AUTH_ENCRYPTION_KEY_PREVIOUS`) still reads the old secrets, which are rewritten with the new key when used.
- Both backends encrypt the same way (one format: version, nonce, ciphertext), so a database stays usable by either.

## Settings

| Variable | Default |
|---|---|
| `UB_AUTH_TWO_FACTOR` | `false` (on: `true`, users can turn it on) |
| `UB_AUTH_TWO_FACTOR_REQUIRED_ROLES` | None |
| `UB_AUTH_TWO_FACTOR_SOCIAL` | `skip` |
| `UB_AUTH_ENCRYPTION_KEY`, `UB_AUTH_ENCRYPTION_KEY_PREVIOUS` | Required when two-factor is on |
| `UB_AUTH_TWO_FACTOR_ISSUER` | The name shown in the authenticator app (`UB_APP_NAME`, else the project's name) |

## The client

```ts
const result = await client.auth.login(email, password);
if (result.twoFactorRequired) {
  await client.auth.verifyTwoFactor(result.ticket, { code: '123456' }); // or { recoveryCode }
}

const { otpauthUrl, secret } = await client.auth.twoFactor.setup();   // the demo draws the QR code
const { recoveryCodes } = await client.auth.twoFactor.enable('123456');
await client.auth.twoFactor.disable('123456');
```

The demo gets the second step on its login page and a "Two-factor authentication" section in its settings (with a QR code library in the frontend, not in the client).

## Database: a new framework migration

| Change | Purpose |
|---|---|
| `ub_auth.two_factor (user_id primary key → users ON DELETE CASCADE, secret_encrypted, enabled_at, last_step)` | One secret per user; a row without `enabled_at` is a setup in progress |
| `ub_auth.recovery_codes (user_id, code_hash, used_at)` | The recovery codes |
| `ub_auth.sessions.two_factor` (boolean) | Whether the session passed a second step |
| `ub_auth.two_factor()`, `ub_auth.disable_two_factor(user_id)` | For SQL |

## Tests

- **Integration (both backends):** setup and enable (wrong code, then right), login with a ticket (right code, wrong 5 times, expired, reused ticket, a code used twice, clock drift of one step), recovery codes (used once, regenerated), disable, required roles (setup ticket only opens setup), passkey login not asked, social `skip` and `ask`, password reset still asking, `ub_auth.two_factor()` in SQL, the encryption key (missing, previous key, rewritten), the emails. Codes are computed in the tests from the secret, with a fake clock.
- **Cross-backend:** a secret set up through Java is checked by Node, and the other way round (one encryption format).
- **E2E:** the demo: turn it on (the test reads the secret and computes codes), log out, log in with a code, with a recovery code, both backends.

## Libraries

- TOTP is a few lines (HMAC-SHA1 over the time step), written in both backends against the RFC's test vectors: no library.
- Encryption: Node's `crypto` and Java's `javax.crypto` (AES-GCM, both built in).

## Build order

1. Migration, setup, enable, disable, the login ticket, both backends, tests.
2. Recovery codes, the emails, `ub_auth.two_factor()`, required roles.
3. The client and the demo; E2E.

## Later

- **Security keys as a second step** (a YubiKey after a password): passkeys already cover these devices as a first step.
- **"Trust this device for 30 days":** a signed cookie that skips the code on a known browser.
- **SMS codes:** only if a project needs them, with a pluggable SMS sender.
