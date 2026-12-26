# Two-factor authentication

> Status: **built**, on [Better Auth](better-auth.md)'s [`twoFactor`](https://better-auth.com/docs/plugins/2fa) plugin.

See also: [authentication.md](authentication.md) · [passwordless.md](passwordless.md) · [social-login.md](social-login.md)

## The need

A stolen password (or email account) must not be enough. After the first step, the user proves a second thing they have: a code from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, …). Optional for users; an app can [require it](#requiring-it) for some roles (`admin`). Default mode only: in [external mode](external-auth.md), Keycloak does it.

On with `auth.two-factor.enabled: true`. `client.authConfig()` says whether it is on (`twoFactor`), and the session's user whether they turned it on (`twoFactorEnabled`).

- **Codes from an app (TOTP):** a secret shared once (by QR code), then a 6-digit code that changes every 30 seconds.
- **Recovery codes** (Better Auth: backup codes): 10 single-use codes, given once when two-factor is turned on, for a lost phone.
- **Passkeys count as two factors** (a device plus a fingerprint or PIN, [passwordless.md](passwordless.md#passkey-rules)).

## Which logins ask for it

| First step | With two-factor on |
|---|---|
| Password | A code is asked |
| Email code | A code is asked (the email alone is one factor) |
| Passkey | **Not asked**: already two factors |
| Social login (Google…) | Not asked: the provider has its own two-factor. A user whose role [requires it](#requiring-it) passes it after the login, on the same session |

## Turning it on

```ts
// plugins: [twoFactorClient()], from 'better-auth/client/plugins'
const { data } = await authClient.twoFactor.enable({ password });
// data.totpURI: show it as a QR code; data.backupCodes: show them once
await authClient.twoFactor.verifyTotp({ code: '123456' }); // the first code from the app: on

await authClient.twoFactor.generateBackupCodes({ password }); // 10 new ones; the old ones stop working
await authClient.twoFactor.disable({ password });
```

**The password** is needed when the account has one. An account without one (email login, passkeys, a provider) needs a login less than a day old instead (`403 SESSION_NOT_FRESH`: log in again).

**A confirmed email address** is needed to turn it on (`403 EMAIL_NOT_VERIFIED`), as for a [passkey](passwordless.md#passkeys): otherwise someone who opened an account with another person's address could lock them out, since a password reset doesn't turn it off.

An email tells the user when it is turned on, and when it is turned off.

## Logging in with it

```ts
const { data } = await authClient.signIn.email({ email, password }); // or signIn.emailOtp
if (data && 'twoFactorRedirect' in data) {
  await authClient.twoFactor.verifyTotp({ code: '123456' }); // or verifyBackupCode({ code })
}
```

- **The login waits 5 minutes** for its code, in a cookie: use [cookie mode](../get-started/client.md#session-cookie-or-token), a browser's default. After 5 wrong codes, log in again (`TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE`).
- **A code works once:** an accepted code is remembered for 2 minutes, so a code seen over a shoulder can't be used again. One step before or after is accepted (clocks drift).
- **A recovery code** is used up; an email tells the user, with how many are left.
- **Locking:** 10 wrong codes in a row lock the account's second step for 15 minutes (`ACCOUNT_TEMPORARILY_LOCKED`).
- **"Trust this device":** `verifyTotp({ code, trustDevice: true })`, and this browser isn't asked again for 30 days. Its logins then pass one step only: `ub.two_factor()` is false for them, and a role that requires two-factor asks for the code anyway.

## Requiring it

`auth.two-factor.required-roles: [admin, finance]`: users with one of these roles must use two-factor. A session of theirs that hasn't passed a second step gets `403 two_factor_required` everywhere except `/api/auth/get-session`, `/api/auth/config`, logging out, confirming the address (`/api/auth/send-verification-email`, `/api/auth/verify-email`) and `/api/auth/two-factor/*`. [Realtime](../features/realtime.md) too: the live channels' socket closes with `4403`, and a connection open when the user gets the role closes within 30 seconds.

- **Without it set up:** they log in, confirm their address if they haven't, then set it up before anything else; after the first code, the session is allowed everywhere.
- **With it, after a social login or on a trusted device:** `verifyTotp({ code })` on the session.
- **On a [login server](login-server.md#the-login-page):** into no app before it.

**In SQL:** the request knows whether its session passed a second step: **`ub.two_factor()`** is true after a code or a passkey login. It is false in a [job](../features/jobs.md#who-the-job-runs-as), which has no session. A function or a policy can require it, for example only for one action:

```sql
IF NOT ub.two_factor() THEN
    RAISE EXCEPTION 'This action needs two-factor authentication' USING ERRCODE = '42501';
END IF;
```

The backend sets it per request from the session (`app.two_factor`, as `app.user_id`, [authentication.md](authentication.md#what-the-framework-sets-on-each-request)) for `/api/rpc/*`. A project route passes it: `ub.db.transaction(work)`. In its code, `ub.twoFactor()` answers the same.

## Lost phone

- **A recovery code**, then the user turns two-factor off and on again with the new phone.
- **No recovery code left:** an administrator, in SQL: `SELECT ub.disable_two_factor(id, 'https://app.example.com') FROM ub.users WHERE email = '…'` (the second argument is the email's link; like `grant_role`: SQL only, never an endpoint). The user is told by email.
- **A password reset doesn't turn it off:** after the reset, logging in still asks for the code. Otherwise anyone with the user's email account would get in.

## Storage and secrets

| Data | Stored as |
|---|---|
| The secret shared with the app, the recovery codes | **Encrypted** with `auth.secret`, in `ub.two_factors`: the backend must read them to check codes, so they can't be hashes; a database leak alone gives nothing |
| Whether a session passed the second step | `ub.sessions.two_factor` |
| Used codes | `ub.verifications`, 2 minutes |

**Changing `auth.secret` makes every user's two-factor unusable** (the secrets can't be read): it already logs everyone out; with two-factor on, keep it with the database's backups.

## Settings

| Setting | |
|---|---|
| `auth.two-factor.enabled` | `true`: users can turn it on. Not written: off |
| `auth.two-factor.issuer` | Required with two-factor: the name shown in the authenticator app, e.g. the host of `frontend.url` |
| `auth.two-factor.required-roles` | A list of roles that must use it. Not written: none |

The demo has the second step on its login page and a "Two-factor authentication" section (the QR code drawn with the `qrcode` package). `projects/react` has Better Auth UI's. `projects/angular` has its own, to copy: in its settings page, and the login's second step.

## Tests

- **Integration** (`framework/packages/auth/test/two-factor.it.ts`, codes computed from the secret in `test/totp.ts`): on and off, with a password or a recent login; an address not confirmed; a password login and an email login waiting for the code; a code used twice; recovery codes; required roles, on a session that skipped it; `ub.disable_two_factor`; `ub.two_factor()`; many wrong codes at once.
- **E2E** (`projects/demo/e2e/tests/ui/two-factor.spec.ts`): the demo: confirm the address with the email's link, turn it on (the test reads the key and computes codes), log out, log in with a code, then a recovery code, turn it off.

## Later

- **Rotating `auth.secret`** with the old one still reading (Better Auth supports versioned secrets).
- **Security keys as a second step** (a YubiKey after a password): passkeys already cover these devices as a first step.
- **SMS codes:** only if a project needs them (cost, SIM swapping), with a pluggable SMS sender.
