# Better Auth's plugins

> Status: **built**: any [Better Auth plugin](https://better-auth.com/docs/concepts/plugins), its own or anyone's, given to `auth()`.

See also: [better-auth.md](better-auth.md) (what Unobase runs already) · [authentication.md](authentication.md) · [migrations.md](../database/migrations.md)

Organizations, usernames, phone numbers, magic links, API keys, single sign-on… Unobase's auth runs on Better Auth, so its plugins work in your backend.

## Adding one

**1. Give it to `auth()`:**

```ts
import { organization } from 'better-auth/plugins';

const unobase = await mountUnobase(app, {
  features: [
    auth({
      plugins: [
        organization({
          sendInvitationEmail: async ({ id, email }) => {
            await unobase.db.asSystem(
              (sql) => sql`SELECT ub.send_email(${email}, 'Join us', ${`https://app.example.com/join/${id}`})`,
            );
          },
        }),
      ],
    }),
    rpc(),
  ],
});
```

**2. Start the backend.** When the plugin needs tables, it doesn't start, and prints the SQL that makes them. Put it in a new migration (`db/migrations/V7__organizations.sql`) and run `unobase migrate`. The tables are in `ub`, named as the framework's: `ub.organizations`, `ub.members`, `ub.members.user_id`.

**3. Call it from the frontend,** with Better Auth's own client next to Unobase's:

```ts
import { createAuthClient } from 'better-auth/client';
import { organizationClient } from 'better-auth/client/plugins';

const authClient = createAuthClient({
  baseURL: `${backendUrl}/auth`,
  plugins: [organizationClient()],
  fetchOptions: { credentials: 'include' }, // or auth: { type: 'Bearer', token: () => client.token ?? '' }
});
await authClient.organization.create({ name: 'Acme', slug: 'acme' });
```

It uses the same session: log in with `client.auth.login`, as before.

## In your SQL

Requests can't read the tables in `ub`. A function of yours can, for the user who asks:

```sql
CREATE OR REPLACE FUNCTION fn.my_organizations() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
    SELECT o.name FROM ub.organizations o
    JOIN ub.members m ON m.organization_id = o.id
    WHERE m.user_id = ub.user_id()
$$;
```

`SECURITY DEFINER` runs it as the tables' owner, which policies don't stop: the `WHERE` is the only lock. In your backend's code, call Better Auth itself: `unobase.auth.betterAuth.api`.

## What changes in your app

- **The plugin's endpoints** are under `/auth`, open to the backend's login check: Better Auth checks the session itself. `/auth/get-session` is served too, for its client. The rest of Better Auth's own endpoints stay closed: `/auth/login`, `/auth/signup` and the others are the one way in.
- **A plugin's refusal** on Unobase's endpoints (a banned user, a leaked password) is an error like the others: `{"error": "banned_user", "message": …}`.
- **A plugin that guards the login** ([captcha](https://better-auth.com/docs/plugins/captcha)) guards Unobase's signup, login, password reset and email login too. The page sends its answer in the header `x-captcha-response`, with the client's `fetch` option.
- **A plugin's roles are its own.** The `admin` and `organization` plugins keep theirs in their tables: `ub.has_role()` doesn't read them, and `ub.grant_role()` doesn't write them.
- **A login by a plugin** (`/auth/sign-in/username`) with [two-factor](two-factor.md) on answers `twoFactorRedirect`: then `client.auth.verifyTwoFactor(null, { code })`, in the same browser. Better Auth asks for the second step after a password (email, username, phone number), not after a magic link.

## Not these

| Plugin | Instead |
|---|---|
| `twoFactor`, `passkey`, `emailOTP`, `oauthProvider`, `jwt`, `bearer`, `oneTimeToken` | Unobase runs them: [two-factor](two-factor.md), [passkeys and codes by email](passwordless.md), [the login server](login-server.md). `auth()` refuses them |
| `multiSession`, `lastLoginMethod` | They follow Better Auth's own login endpoints, not Unobase's: they see provider logins only |

In [external mode](external-auth.md), the login server has the accounts: the plugins are off, and the log says so.

## Upgrading Better Auth

A newer version may need a column more, a plugin's or its own. The backend says so when it starts, with the SQL: add it in a migration, as above.
