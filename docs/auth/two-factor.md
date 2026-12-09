# Two-factor authentication

> Status: **built** (2026-12-06), on [Better Auth](better-auth.md)'s `twoFactor` plugin, behind our own `/auth/two-factor/*` endpoints.

See also: [authentication.md](authentication.md) · [passwordless.md](passwordless.md) · [social-login.md](social-login.md)

## The need

A stolen password (or email account) must not be enough. After the first step, the user proves a second thing they have: a code from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, …). Optional for users; an app can require it for some roles (`admin`). Default mode only: in [external mode](external-auth.md), Keycloak does it.

On with `auth.two-factor.enabled: true` (off by default: the endpoints answer 404). `GET /auth/providers` says whether it is on (`twoFactor`), and `GET /auth/me` whether the user turned it on (`twoFactor`).

## The second step: authenticator app codes (TOTP)

The standard (RFC 6238) every authenticator app supports: a secret shared once (by QR code), then a 6-digit code that changes every 30 seconds.

- **Recovery codes:** 10 single-use codes (`xxxxx-xxxxx`), given once when two-factor is turned on, for a lost phone.
- **Passkeys count as two factors** (a device plus a fingerprint or PIN, [passwordless.md](passwordless.md#passkey-rules)): no code is asked after a passkey login, and the session counts as having passed the second step.
- **SMS codes:** no (cost, SIM swapping); see [Later](#later).

## Which logins ask for it

| First step | With two-factor on |
|---|---|
| Password | A code is asked |
| Email code | A code is asked (the email alone is one factor) |
| Passkey | **Not asked**: already two factors |
| Social login (Google…) | Not asked: the provider has its own two-factor. A user whose role [requires it](#requiring-it) passes it after the login, on the same session |

## Turning it on

1. `POST /auth/two-factor/setup { password }` (logged in) → `{ otpauthUrl, secret }`. The frontend shows the URL as a QR code, and the secret for typing. Nothing is on yet.
2. The user scans it and types the current code: `POST /auth/two-factor/enable { code }` → `{ recoveryCodes: [10 codes] }`, shown **once**. Two-factor is on, and the current session counts as having passed it (same token).
3. An email tells the user (kind `two_factor_enabled`, [Email texts](authentication.md#email-texts)).

**The password** is needed to set it up, turn it off and get new recovery codes when the account has one (`400 password_required`, `invalid_password`). An account without one (email login, passkeys, a provider) needs a login less than a day old instead (`403 session_not_fresh`: log in again). Better Auth's rule.

Other endpoints, logged in:

| Endpoint | |
|---|---|
| `POST /auth/two-factor/disable { code \| recoveryCode, password }` | Off; `204`. An email tells the user (`two_factor_disabled`) |
| `POST /auth/two-factor/recovery-codes { code, password }` | 10 new recovery codes; the old ones stop working |

## Logging in with it

```text
POST /auth/login { email, password }                      or POST /auth/email-login/verify { email, code }
  → 200 { "twoFactorRequired": true, "ticket": "…" }      no session yet, no cookie
POST /auth/two-factor/verify { ticket, code }             or { ticket, recoveryCode }
  → 200 { token, user }                                   the session, as a normal login (and its cookie)
```

- **The ticket** works once, for 5 minutes, with at most **5 wrong codes** (`400 too_many_attempts`: log in again); then `400 invalid_ticket`. It is the value of Better Auth's signed `two_factor` cookie, carried in the body (the API serves clients without cookies too); its row is in `ub_auth.verifications`. It only opens `/auth/two-factor/verify`.
- **A code works once:** an accepted code is remembered for 2 minutes, so a code seen over a shoulder can't be used again (`400 invalid_code`). One step before or after is accepted (clocks drift).
- **A recovery code** is used up; an email tells the user, with how many are left (`recovery_code_used`).
- **Locking:** 10 wrong codes in a row lock the account's second step for 15 minutes (`429 too_many_attempts`), on tickets (Better Auth) and on sessions (ours).
- `/auth/two-factor/verify` **without a ticket**, logged in: the second step for the current session (a social login of a user whose role requires it). The answer is the same session, now counted as having passed it.

## Requiring it

`auth.two-factor.required-roles: admin,finance`: users with one of these roles must use two-factor. A session of theirs that hasn't passed a second step gets `403 two_factor_required` everywhere except `/auth/me`, `/auth/providers`, `/auth/logout`, and setting up or passing two-factor (`/auth/two-factor/setup`, `enable`, `verify`).

- **Without it set up:** they log in, then set it up before anything else; after `enable`, the session is allowed everywhere.
- **With it, after a social login:** a code on `/auth/two-factor/verify` (no ticket).

**In SQL:** the request knows whether its session passed a second step: **`ub_auth.two_factor()`** is true after a code or a passkey login. A function or a policy can require it, for example only for one action:

```sql
IF NOT ub_auth.two_factor() THEN
    RAISE EXCEPTION 'This action needs two-factor authentication' USING ERRCODE = '42501';
END IF;
```

The backend sets it per request from the session (`app.two_factor`, as `app.user_id`, [authentication.md](authentication.md#what-the-framework-sets-on-each-request)) for `/rpc/*`. A project route passes it: `db.asUser(user.id, work, { twoFactor: c.get('twoFactorPassed') })`.

## Lost phone

- **A recovery code**, then the user turns two-factor off and on again with the new phone.
- **No recovery code left:** an administrator, in SQL: `SELECT ub_auth.disable_two_factor(id, 'https://app.example.com') FROM ub_auth.users WHERE email = '…'` (the second argument is the email's link; like `grant_role`: SQL only, never an endpoint). The user is told by email.
- **A password reset doesn't turn it off:** after the reset, logging in still asks for the code. Otherwise anyone with the user's email account would get in.

## Storage and secrets

| Data | Stored as |
|---|---|
| The TOTP secret | **Encrypted** with `auth.secret` (Better Auth's symmetric encryption): the backend must read it to check codes, so it can't be a hash; a database leak alone gives nothing |
| Recovery codes | Encrypted the same way (Better Auth's default) |
| Used codes | `ub_auth.verifications` rows `totp-used:<user>:<code>`, 2 minutes |

**Changing `auth.secret` makes every user's two-factor unusable** (the secrets can't be read): it already logs everyone out; with two-factor on, keep it with the database's backups. Rotating it while keeping the old one for reading is [later](#later).

## Settings

| Setting | Default |
|---|---|
| `auth.two-factor.enabled` | `false` (on: `true`, users can turn it on) |
| `auth.two-factor.required-roles` | None (comma-separated roles; needs `auth.two-factor.enabled: true`) |
| `auth.two-factor.issuer` | The name shown in the authenticator app, e.g. the host of `frontend.url`. Required with two-factor |

## The client

```ts
const result = await client.auth.login(email, password);
if ('ticket' in result) {
  await client.auth.verifyTwoFactor(result.ticket, { code: '123456' }); // or { recoveryCode }
}

const { otpauthUrl, secret } = await client.auth.twoFactor.setup(password); // the demo draws the QR code
const recoveryCodes = await client.auth.twoFactor.enable('123456');
await client.auth.twoFactor.disable({ code: '123456' }, password);
const fresh = await client.auth.twoFactor.recoveryCodes('123456', password);
```

`verifyEmailLogin` answers the same way as `login`. `verifyTwoFactor(null, …)`: the second step on the current session.

The demo has the second step on its login page and a "Two-factor authentication" section (the QR code drawn with the `qrcode` package, in the frontend, not in the client).

## How it is built

- **Better Auth's `twoFactor` plugin** (`allowPasswordless`), its tables mapped to ours: `ub_auth.two_factors` (secret, recovery codes, `verified` false during setup, the failure counter and lock) and `ub_auth.users.two_factor_enabled`. Only our endpoints are served; they call the plugin on the server (`auth.api.*`).
- **The ticket:** Better Auth's password sign-in answers `twoFactorRedirect` and sets its signed `two_factor` cookie; we return the cookie's value. For an email login (ours), we make the same row and sign it the same way. `verify` rebuilds the cookie from the ticket.
- **`ub_auth.sessions.two_factor`:** set by our endpoints after a code, and by a passkey login.
- **Same token:** Better Auth replaces the session when two-factor is turned on or off; we give the new session the old token, so the user stays logged in where they are.
- **Codes once:** Better Auth checks the code (±1 step); we remember used codes, under a per-user advisory lock.

## Tests

- **Integration** (`framework/packages/auth/test/two-factor.it.ts`, codes computed from the secret in `test/totp.ts`): setup (password needed, wrong), enable (wrong code, then right; token kept), a login's ticket (right code, used ticket, a code used twice, clock drift, 5 wrong codes), recovery codes (used once, the email, new ones), the email login asking, a passkey login not asking, a password reset still asking, turning it off (code, recovery code, password), the 15-minute lock, `ub_auth.disable_two_factor`, required roles and the second step on a session, `ub_auth.two_factor()`, off → 404.
- **E2E** (`projects/demo/e2e/tests/ui/two-factor.spec.ts`): the demo: turn it on (the test reads the key and computes codes), log out, log in with a code, then a recovery code, turn it off.

## Later

- **Rotating `auth.secret`** with the old one still reading (Better Auth supports versioned secrets).
- **Security keys as a second step** (a YubiKey after a password): passkeys already cover these devices as a first step.
- **"Trust this device for 30 days":** a signed cookie that skips the code on a known browser.
- **SMS codes:** only if a project needs them, with a pluggable SMS sender.
