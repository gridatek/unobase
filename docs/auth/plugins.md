# Better Auth's plugins

> Status: **built**: any [Better Auth plugin](https://better-auth.com/docs/concepts/plugins), its own or anyone's, given to `auth()`.

See also: [better-auth.md](better-auth.md) (what Unobase runs already) · [authentication.md](authentication.md) · [migrations.md](../database/migrations.md)

Organizations, usernames, phone numbers, magic links, API keys, single sign-on… Unobase's auth runs on Better Auth, so its plugins work in your backend.

## Adding one

**1. Give it to `auth()`:**

```ts
import { organization } from 'better-auth/plugins';

const ub = await mountUnobase(app, {
  features: [
    auth({
      plugins: [
        organization({
          sendInvitationEmail: async ({ id, email }) => {
            await ub.sendTemplate(email, 'invitation', { id }); // yours, in unobase.yaml: docs/features/email.md
          },
        }),
      ],
    }),
    rpc(),
  ],
});
```

**2. Start the backend.** When the plugin needs tables, it doesn't start, and prints the SQL that makes them. Put it in a new migration (`db/migrations/V7__organizations.sql`) and run `unobase migrate`. The tables are in `ub`, named as the framework's: `ub.organizations`, `ub.members`, `ub.members.user_id`. A name you give in the plugin's own `schema` option is kept.

**3. Add its client's plugin** to [your Better Auth client](../get-started/client.md#logging-in-better-auths-client):

```ts
import { createAuthClient } from 'better-auth/client';
import { organizationClient } from 'better-auth/client/plugins';

const authClient = createAuthClient({ ...client.authOptions, plugins: [organizationClient()] });
await authClient.organization.create({ name: 'Acme', slug: 'acme' });
```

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

`SECURITY DEFINER` runs it as the tables' owner, which policies don't stop: the `WHERE` is the only lock.

**Rows shared by an organization:** the same kind of function, in the policies of your table.

```sql
CREATE FUNCTION public.is_member(organization_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
    SELECT EXISTS (SELECT 1 FROM ub.members m
                   WHERE m.organization_id = is_member.organization_id AND m.user_id = ub.user_id())
$$;

CREATE POLICY members_read ON public.organization_notes FOR SELECT
    USING (public.is_member(organization_id));
```

`projects/react` has all of it: the plugin, its tables, its invitations by email, [Better Auth UI](https://github.com/better-auth-ui/better-auth-ui)'s pages for it, and the notes of an organization. It has usernames too, a plugin that adds a column to `ub.users`.

In a plugin's endpoints and `after` hooks, `ub.getCurrentUser()` and `ub.user_id()` inside `ub.db.transaction` refer to the caller of the request. This works with session cookies, Bearer tokens and [API keys](#api-keys) that provide a session.

You can also call Better Auth directly from your backend through `ub.auth.betterAuth.api`.

## API keys

For a script or another server that calls your app as one of its users, with [Better Auth's plugin](https://better-auth.com/docs/plugins/api-key), `@better-auth/api-key`:

```ts
import { apiKey } from '@better-auth/api-key';

auth({ plugins: [apiKey({ enableSessionForAPIKeys: true, rateLimit: { maxRequests: 1000, timeWindow: 60_000 } })] });
```

```bash
curl -X POST https://api.example.com/api/rpc/list_my_projects -H 'x-api-key: <key>' -H 'Content-Type: application/json' -d '{}'
```

The key is its user everywhere: your SQL functions and policies, your routes, files. Without `enableSessionForAPIKeys`, it is nobody.

- **Its limit:** Better Auth allows a key **10 requests a day** unless you set `rateLimit`. Over it: `429`, `rate_limited`.
- **A wrong or expired key** is refused with the plugin's own error (`401`, `invalid_api_key`), on a public function too. A banned user's key is nobody's on your functions and routes, but Better Auth's own endpoints (`/api/auth/*`) still take it: delete the key too.
- **No second step:** `ub.two_factor()` is false for a key, and a [role that requires two-factor](two-factor.md#requiring-it) can't use one, on Better Auth's endpoints either.
- **No realtime:** a channel needs a session.

## Guests

Someone plays or tries your app without an account, with Better Auth's [`anonymous`](https://better-auth.com/docs/plugins/anonymous) plugin. A guest is a user like the others, only without an email and a password: they have an id, a session, rows of their own, and [realtime channels](../features/realtime.md#guests).

```ts
import { anonymous } from 'better-auth/plugins';

auth({
  plugins: [
    anonymous({
      // The guest signs up, or logs in: what is theirs goes to that user, but where the user has it already.
      onLinkAccount: async ({ anonymousUser: { user: guest }, newUser: { user } }) => {
        await ub.db.asSystem((sql) => sql`
          UPDATE public.players p SET user_id = ${user.id}
          WHERE p.user_id = ${guest.id}
            AND NOT EXISTS (SELECT 1 FROM public.players own WHERE own.room_id = p.room_id AND own.user_id = ${user.id})`);
      },
    }),
  ],
});
```

```sql
-- unobase/db/migrations/V7__guests.sql
ALTER TABLE ub.users ADD COLUMN is_anonymous boolean DEFAULT false;

CREATE POLICY backend_players ON public.players USING (NOT ub.is_authenticated() AND NOT ub.is_anonymous());
```

```ts
// The app
import { anonymousClient } from 'better-auth/client/plugins';

const authClient = createAuthClient({ ...client.authOptions, plugins: [anonymousClient()] });

const { data: session } = await authClient.getSession();
if (!session) await authClient.signIn.anonymous(); // a guest, until they sign up or log in
```

`projects/game` has all of it: a guest plays, then signs up and stays the same player.

- **Signing up gives them another id,** and so does logging in: the guest is deleted just after `onLinkAccount`, with the rows it didn't move (`REFERENCES ub.users (id) ON DELETE CASCADE`). An error in `onLinkAccount` refuses the login, so think of what the user has already, as above. With `auth.require-verified-email`, they stay a guest until they have confirmed their address and log in.
- **On a table with a policy, let the backend's own work in,** as the last line above: `onLinkAccount` runs outside a request, and policies apply to it. Without that line, no row is moved, without an error, and the guest's rows are deleted ([everyone's rows](../get-started/sql-to-node.md#everyones-rows)).
- **A guest is logged in.** `ub.is_authenticated()` is true, and `ub.is_anonymous()` false: that one is for a visitor, who has no session. In the app, `session.user.isAnonymous`. In SQL, for what guests may not do, a function of yours:

  ```sql
  CREATE OR REPLACE FUNCTION public.is_guest() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$
      SELECT coalesce((SELECT is_anonymous FROM ub.users WHERE id = ub.user_id()), false)
  $$;
  ```

- **Their session is all they have:** once logged out, or on another device, nothing logs a guest back in. To leave, `authClient.deleteAnonymousUser()` deletes them too.
- **No emails:** their address is made up, and `ub.sendEmailToUser` sends nothing to it.
- **Limits:** a guest is a login, so `auth.rate-limit.login` a minute from one address (10 in the files of `unobase init`), [as the others](login-server.md#limits-per-address). For a class that starts a game together behind one address, raise it.
- **Those who don't come back** stay in `ub.users`. A [job](../features/jobs.md#schedules) deletes the ones whose session is over:

  ```sql
  CREATE OR REPLACE FUNCTION ub.job_delete_guests(payload jsonb) RETURNS void
  LANGUAGE sql
  AS $$
      DELETE FROM ub.users u
      WHERE u.is_anonymous
        AND NOT EXISTS (SELECT 1 FROM ub.sessions s WHERE s.user_id = u.id AND s.expires_at > now())
  $$;

  SELECT ub.schedule_job('delete_guests', '0 4 * * *', 'delete_guests');
  ```

## What changes in your app

- **The plugin's endpoints** are under `/api/auth`, next to Better Auth's others, open to the backend's login check: Better Auth checks the session itself. In dev mode, `/api/docs` lists them, a section a plugin ([openapi.md](../database/openapi.md#served-in-dev-mode-only)).
- **A plugin that guards the login** ([captcha](https://better-auth.com/docs/plugins/captcha)) works as its documentation says; a frontend on another origin may send its header, `x-captcha-response`. To keep robots from sending emails, name every endpoint that sends one:

  ```ts
  captcha({
    provider: 'cloudflare-turnstile',
    secretKey: process.env.TURNSTILE_SECRET_KEY!,
    endpoints: ['/sign-up/email', '/request-password-reset', '/send-verification-email', '/email-otp/send-verification-otp'],
  });
  ```

- **A plugin's roles are its own.** The `organization` plugin keeps its members' in its tables: `ub.has_role()` doesn't read them, and `ub.grant_role()` doesn't write them.
- **With [two-factor](two-factor.md) on**, a login by a plugin's password (`signIn.username`, a phone number) waits for the code as an email's does. A magic link doesn't.
- **10 wrong passwords in a row lock the account** ([authentication.md](authentication.md#endpoints-and-sessions)), whether the user is named by email, `username` or `phoneNumber`: one count for the three.
- **A password reset by phone** (`phoneNumber`) doesn't confirm the email address, as a reset link does.

## Not these

Unobase runs `admin`, `twoFactor`, `passkey`, `emailOTP`, `oauthProvider`, `jwt`, `bearer`, `customSession` and `oneTimeToken` itself: [the users' admin](../features/admin.md#the-users), and by its settings [two-factor](two-factor.md), [passkeys and codes by email](passwordless.md), [the login server](login-server.md). `auth()` refuses them.

In [external mode](external-auth.md), the login server has the accounts: the plugins are off, and the log says so.

## Upgrading Better Auth

A newer version may need a column more, a plugin's or its own. The backend says so when it starts, with the SQL: add it in a migration, as above.
