# The user's account

> Status: **built**: name and picture, password, email address, sessions, deleting the account.

See also: [authentication.md](authentication.md) · [two-factor.md](two-factor.md) · [social-login.md](social-login.md) · [client.md](../get-started/client.md)

What a logged-in user changes on their own account. Your app has the page; the calls are [Better Auth's](https://better-auth.com/docs/concepts/users-accounts), with its own client ([how to make it](../get-started/client.md#logging-in-better-auths-client)):

```ts
await authClient.updateUser({ name: 'Ada Lovelace', image: 'https://…' });
await authClient.updateUser({ locale: 'fr' }); // the language of their emails (docs/features/translations.md)

await authClient.changePassword({ currentPassword, newPassword, revokeOtherSessions: true });
await authClient.changeEmail({ newEmail: 'ada@new.example', callbackURL: '/settings' });

const { data: sessions } = await authClient.listSessions(); // [{ id, token, userAgent, ipAddress, createdAt, … }]
await authClient.revokeSession({ token: sessions[1].token });
await authClient.revokeOtherSessions();

await authClient.deleteUser({ password });
```

[Better Auth UI](https://github.com/better-auth-ui/better-auth-ui) has these pages ready made for React: `projects/react` uses them. For Angular, `projects/dashboard` has them on one page, to copy (`frontend/src/app/my-account/`).

In [external mode](external-auth.md), the login server has the accounts: these answer 404.

What Unobase adds is below: the emails, and what your tables decide.

## The password

Changing it needs the current one. An email tells the user, and a reset link sent before stops working.

A user without a password (a login provider, a passkey, a code by email) sets one with the "forgot password" link ([authentication.md](authentication.md#email-verification-and-password-reset)). If they never confirmed their address, they link their provider again afterwards.

## The email address

- **From a confirmed address, both agree:** a link goes to the **old** address, which allows the change; opening it sends a link to the **new** one, which changes it. Someone with an open session can't take the account away by themselves.
- **From an address never confirmed** (a typo at signup, a login provider that [gave none](social-login.md#no-email-address)): changed at once, and the new one gets a link to confirm it.

The links last 24 hours, and at most one of each leaves a minute, counted per new address: a typo can be corrected at once. The answer is the same when the new address already has an account.

## Deleting the account

With the password, when the account has one; else with a login less than a day old (`SESSION_NOT_FRESH`: log in again). An email says it is done.

The user goes, and with them every row that references `ub.users` with `ON DELETE CASCADE`: the framework's (sessions, ways to log in, files, with the files themselves), and your tables'.

**Your tables decide.** A reference without `ON DELETE` refuses the deletion, for data you must keep (an invoice): the user gets `409 ACCOUNT_IN_USE`, nothing changes, and the backend's log names the constraint. To keep the row and let the user go:

```sql
user_id uuid REFERENCES ub.users (id) ON DELETE SET NULL
```

## The emails

Each has a default text and [its template](../features/email.md#authentication-email-templates): `password-changed`, `email-change` and `account-deleted`, [in the user's language](../features/translations.md) if you translate it.
