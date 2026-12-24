# The user's account

> Status: **built**: name and picture, password, email address, sessions, deleting the account.

See also: [authentication.md](authentication.md) · [two-factor.md](two-factor.md) · [social-login.md](social-login.md) · [client.md](../get-started/client.md)

What a logged-in user changes on their own account. Your app has the page; the backend has the rules.

| Endpoint | What |
|---|---|
| `PATCH /auth/me` `{name, image}` | The name (200 characters at most), the picture (an http(s) address, or null), or both. Answers the user |
| `POST /auth/change-password` `{password, newPassword}` | Logs out the user's other sessions; an email tells them |
| `POST /auth/change-email` `{email, password}` | A link to the new address, which changes it |
| `GET /auth/sessions` | Where the user is logged in: device, address, dates. Never the tokens |
| `DELETE /auth/sessions/{id}` | Logs out one of them |
| `DELETE /auth/sessions` | Logs out all of them but this one |
| `POST /auth/delete-account` `{password, code}` | Deletes the account, for good |

```ts
await client.auth.updateUser({ name: 'Ada Lovelace' });
await client.auth.changePassword({ password, newPassword });
await client.auth.changeEmail({ email: 'ada@new.example', password });
const sessions = await client.auth.sessions(); // [{ id, current, userAgent, ipAddress, createdAt, lastSeenAt, expiresAt }]
await client.auth.endSession(sessions[1].id);
await client.auth.endOtherSessions();
await client.auth.deleteAccount({ password });
```

In [external mode](external-auth.md), the login server has the accounts: these answer 404.

## Is it really the user?

Changing the password or the address, and deleting the account, could take the account from its owner. So they ask for:

- **the password**, when the account has one (`password_required`, `invalid_password`);
- **else a login less than a day old** (`session_not_fresh`: log in again). Users of a login provider, a passkey or an email code have no password;
- **to delete, a code too** when [two-factor](two-factor.md) is on (`code_required`).

Wrong passwords count in the [limits per address](login-server.md#limits-per-address).

## The password

A user without one sets it with the same call, without `password`. A reset link sent before stops working.

## The email address

1. `change-email` sends a link to the **new** address: `/verify-email?token=…` on your frontend, the page that already confirms a signup's address.
2. Opening it changes the address, confirmed, and tells the **old** one.

Nothing changes before the link is opened. It lasts 24 hours, only the last one works, and at most one leaves a minute. The answer is the same when the new address already has an account: its owner gets an email that says so. An address taken in the meantime answers `email_taken`.

A user whose login provider gave no address ([social-login.md](social-login.md#no-email-address)) gives theirs this way.

## Deleting the account

The user goes, and with them every row that references `ub.users` with `ON DELETE CASCADE`: the framework's (sessions, ways to log in, roles, files, with the files themselves), and your tables'.

**Your tables decide.** A reference without `ON DELETE` refuses the deletion, for data you must keep (an invoice): the user gets `account_in_use`, nothing changes, and the backend's log names the constraint. To keep the row and let the user go:

```sql
user_id uuid REFERENCES ub.users (id) ON DELETE SET NULL
```

## The emails

Each has a default text and [its template](../features/email.md#authentication-email-templates): `password-changed`, `email-change`, `email-changed`, `account-deleted`, and `account-exists`, sent to the owner of an address someone else tried to use.
