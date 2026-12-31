# Passwordless login: email link, email code, passkeys

> Status: **built**: email login, on [Better Auth](better-auth.md)'s [`emailOTP`](https://better-auth.com/docs/plugins/email-otp) plugin, and passkeys, on its [`passkey`](https://better-auth.com/docs/plugins/passkey) plugin.

See also: [authentication.md](authentication.md) · [social-login.md](social-login.md) · [two-factor.md](two-factor.md) · [email.md](../features/email.md)

## The need

Logging in without a password: fewer forgotten passwords, nothing to leak or reuse. Two ways, for the **default mode** (in [external mode](external-auth.md) Keycloak offers both itself):

| Way | How | For |
|---|---|---|
| **Email link or code** | Type your email, then click the link or type the 6-digit code you receive | Every user, any device; also a way to sign up |
| **Passkey** | Face ID, fingerprint, the device's PIN or a security key | Users who already have an account; the fastest and safest login |

Each is turned on by a setting. Unobase then runs Better Auth's plugin, with its table; you add the client's plugin to [your Better Auth client](../get-started/client.md#logging-in-better-auths-client). `client.authConfig()` says what is on, for the login page's buttons.

## Email link or code

```ts
// plugins: [emailOTPClient()], from 'better-auth/client/plugins'
await authClient.emailOtp.sendVerificationOtp({ email, type: 'sign-in' });
await authClient.signIn.emailOtp({ email, otp: '123456' }); // typed, or from the link's page
```

One email, with a **6-digit code** and a **link** to your frontend's `/email-login?email=…&code=…` page. The link carries the same code: one secret, one expiry, one count of wrong tries.

- The code is for typing on the device where the user started, when the email is read on another one (a phone).
- The link's page logs in with the code. Never an address of the backend that logs in when it is opened: mail scanners that open links can't use it up. (That is why Better Auth's `magicLink` plugin is not used: it does.)

### Rules

| Rule | Value |
|---|---|
| Lifetime | 15 minutes, single use; a new email replaces the previous code |
| Attempts | 5 wrong codes and the code is dead (`TOO_MANY_ATTEMPTS`): 6 digits can't be guessed in 5 tries |
| Emails | At most one a minute per address, and 5 an hour (with `auth.rate-limit.enabled`) until a login: past that, the same answer and no email |
| Unknown email | `auth.email-login.signup: true`: the code creates the account, confirmed, without a password; `false`: no email is sent, the same answer |
| An unconfirmed account | Logging in by code to an account that never confirmed its address **removes its password, its linked providers and its sessions**, then confirms it: whoever set them didn't prove they read the email (someone may have signed up with another person's address). Better Auth's own protection |
| Storage | `ub.verifications`, the code hashed |

With [two-factor](two-factor.md) on for the account, the email code is followed by the second step, as a password.

The plugin's codes are for logging in only: a password is reset and an address confirmed with a link ([authentication.md](authentication.md#email-verification-and-password-reset)), so its other endpoints aren't served.

### The email

Use the [`email-login` template](../features/email.md#authentication-email-templates) to customize the message. The text and HTML support `{{ to }}`, `{{ link }}` and `{{ code }}`. The [SQL hook](authentication.md#email-texts) receives the kind `email_login`, and the code in its third argument: `details ->> 'code'`.

### Settings

| Setting | |
|---|---|
| `auth.email-login.enabled` | `true`: on, as in the demo. Not written: off |
| `auth.email-login.signup` | Required with email login. `true`: an unknown address creates the account |

With `auth.password-login: false`, email login alone is enough for the backend to start.

## Passkeys

A passkey is a key pair made by the device (or a password manager, which syncs it): the private key never leaves it, the backend keeps the public key. It is **added to an existing account**, then used to log in.

```ts
// plugins: [passkeyClient()], from '@better-auth/passkey/client'
await authClient.passkey.addPasskey({ name: 'My phone' }); // logged in
await authClient.signIn.passkey();                         // the device's prompt, then logged in

const { data: passkeys } = await authClient.passkey.listUserPasskeys(); // [{ id, name, createdAt, … }]
await authClient.passkey.updatePasskey({ id, name: 'Laptop' });
await authClient.passkey.deletePasskey({ id });
```

**Signing up:** with the email code (or a password, or a login provider), then the app offers "Add a passkey". A passkey alone proves nothing about an email, so it never creates an account.

### Passkey rules

- **A confirmed email address** is needed to add one (`403 EMAIL_NOT_VERIFIED`): otherwise someone who opened an account with another person's address could keep a passkey after the owner takes it back by email login or a password reset.
- **A recent login** (a session less than a day old) is needed to add one (`403 SESSION_NOT_FRESH`): a stolen old session can't add a lasting way in.
- **User verification required** (Face ID, fingerprint or PIN, not just a touch), so a passkey login is worth two factors: [two-factor](two-factor.md) doesn't ask for a code after it, and the session counts as having passed the second step (`ub.two_factor()`). **Discoverable** passkeys: the device knows which ones it has, nothing to type.
- **A name:** given when adding it, else the password manager or platform that made it, when it says ("Google Password Manager", "Windows Hello", "1Password"…), else "Passkey".
- **An email to the user** when a passkey is added (kind `passkey_added` in the hook): an attacker with a session can't add one silently.
- **Never the last way to log in:** removing it is refused (`400 FAILED_TO_UNLINK_LAST_ACCOUNT`), as for a [login provider](social-login.md#linking-accounts).
- **Attestation** (which brand of device made the key) is not asked: it makes passkeys from password managers fail.

### The app's identity

A passkey belongs to a domain: the **RP ID**, `auth.passkeys.rp-id`: the host of `frontend.url` (`app.example.com`), or a parent domain (`example.com`) so the passkeys work on every subdomain. Anything else is refused at startup. Accepted origins: `frontend.url`, and the `cors-origins` on the RP ID's domain. **Changing the RP ID later makes every existing passkey useless.**

Locally, `localhost` works (browsers allow passkeys on it without HTTPS).

A passkey's challenge is kept in a cookie between the two calls: use [cookie mode](../get-started/client.md#session-cookie-or-token), a browser's default.

### Settings

| Setting | |
|---|---|
| `auth.passkeys.enabled` | `true`: on, as in the demo. Not written: off |
| `auth.passkeys.rp-id` | Required with passkeys: the host of `frontend.url`, or a parent domain |
| `auth.passkeys.rp-name` | Required with passkeys: the app's name the device shows |

## The demo

"Email me a code" on its login page, the code form, and the `/email-login` page for the link; "Log in with a passkey" next to the providers, and a passkeys list in "Ways to log in" (add, rename, remove). `projects/dashboard` has passkeys on its login and account pages, to copy.

## Tests

- **Integration:** `email-login.it.ts` (the code, the link's page, one email a minute, signups off, an unconfirmed account losing its password and sessions, more requests at once than database connections, the SQL hook) and `passkeys.it.ts`, with a **software authenticator** (`soft-authenticator.ts`: a P-256 key making real WebAuthn answers): the email, the second step it counts for, the confirmed address and the recent login, another site's passkey, one without user verification.
- **E2E:** the email login through Mailpit (`tests/ui/email-login.spec.ts`); passkeys with Chromium's **virtual authenticator** (`tests/ui/passkeys.spec.ts`: add one in the demo, log out, log in with it, rename, remove).
