# Authentication

> Status: built — email and password, with email verification, password reset and app roles (e.g. `admin`), on [Better Auth](better-auth.md).

See also: [architecture.md](../contributing/architecture.md) · [backend.md](../get-started/backend.md) · [database-structure.md](../database/database-structure.md) · [better-auth.md](better-auth.md) (how it is built on Better Auth) · [social-login.md](social-login.md) (Google, Facebook…) · [passwordless.md](passwordless.md) (a code by email, passkeys) · [two-factor.md](two-factor.md) · [account.md](account.md) (what users change on their account) · [plugins.md](plugins.md) (Better Auth's plugins) · [external-auth.md](external-auth.md) (accounts on a login server, shared by several apps)

## Decisions

- **Built into the framework:** users are stored in the project's own database; `backend` handles signup and login, with the [Better Auth](better-auth.md) library inside it. No external auth service.
- **This page: email and password**, the base every other way to log in builds on ([social-login.md](social-login.md), [passwordless.md](passwordless.md), [two-factor.md](two-factor.md)).
- **Auth tables live in the framework's `ub` schema**, separate from the project's tables.
- **The framework owns the auth tables:** they are framework migrations ([migrations.md](../database/migrations.md#the-frameworks-sql)), updated with the framework. The project keeps its own data about users in its own tables (a `profiles` table, for example), and can customize the emails ([Email texts](#email-texts)).

## Auth tables

The auth tables come with the framework's SQL (`framework/packages/core/sql/migrations/`), applied before the project's `unobase/db/`:

| Table | Purpose |
|---|---|
| `ub.users` | Email, name, picture, `email_verified` (the address was confirmed), `role` (the [roles](#roles), e.g. `admin`), a [ban](../features/admin.md#the-users), dates |
| `ub.accounts` | The ways each user logs in: `credential` holds the password hash (scrypt, or [another app's](existing-users.md) until the first login); the login providers ([social-login.md](social-login.md)) |
| `ub.sessions` | Logged-in sessions — allows logout |
| `ub.verifications` | What works once and expires: password reset links, email login codes, logins in progress |
| `ub.rate_limits` | Better Auth's rate limits and the wrong passwords per email, shared by every backend instance |

They are Better Auth's own tables ([better-auth.md](better-auth.md#database)).

Project tables can reference users:

```text
public.projects.owner_id  →  ub.users.id
```

## Passing the user to PostgreSQL

SQL functions are **exposed automatically**, to logged-in users: without a login, a call is refused with a 401 before any SQL runs, unless the function says [`@public`](../get-started/backend.md#who-may-call-public). On every call, the framework tells PostgreSQL who the user is, and the function reads it with `ub.user_id()` to keep to that user's rows ([below](#whose-rows)). The developer writes no code for this.

### Why it is needed

`backend` connects to PostgreSQL with **one** database account and a pool of connections shared by all users. Without extra steps, PostgreSQL sees every query as coming from `backend`, not from a specific user.

### What the framework sets on each request

1. **Identity** — the user's id, stored in a setting that lasts only for the current transaction:

   ```sql
   SELECT set_config('app.user_id', '<user-uuid>', true);  -- true = this transaction only
   ```

   SQL functions and policies read it with the framework's helpers:

   ```sql
   ub.user_id()            -- current user's id, or NULL if not logged in
   ub.is_authenticated()   -- a user is logged in
   ub.is_anonymous()       -- a visitor's request: nobody is logged in (a guest is: plugins.md, "Guests")
   ```

   Outside a request (the backend's own work, a migration), there is no user and no visitor: both are false.

   With [two-factor](two-factor.md) on, `app.two_factor` too: `ub.two_factor()` is true when the session passed a second step (a code, or a passkey login).

2. **Database role** — limits what the request may do:

   ```sql
   set_config('role', 'ub_caller', true)   -- as SET LOCAL ROLE ub_caller, in one query with the settings above
   ```

   The same role for every caller, a visitor or a logged-in user, set by the framework: you never write it. It reaches your project's tables, not the framework's: a function that reads password hashes or session tokens by mistake gets an error. The tables' policies always apply to it, while the account that **owns** the tables bypasses them.

   It doesn't say who is asking: the three functions above do.

   **It doesn't stop injected SQL**, which can switch the role back. In a function that builds SQL with `EXECUTE`, pass the caller's values with `USING`, never inside the text.

### A refused token

A request that sends `Authorization: Bearer <token>` the backend refuses (an unknown or expired session token, a session that was logged out; in external mode an invalid access token or one of a session that ended) gets **401** `unauthorized` ("Your session ended or the token is invalid: log in again"), on every path but `/api/auth/*` and public files (`/api/storage/public/*`). It does **not** run as a visitor's: otherwise a logged-out user would get a visitor's answer from a `@public` function, and the app couldn't tell.

- **`/api/auth/*` is the exception:** logging in or signing up again works even while the client still sends the old token; `/api/auth/get-session` answers `null`.
- **A stale session cookie stays anonymous:** browsers keep sending a cookie after its session ended, to every request on the site (public files, the login page). A function that needs a login answers it 401, as to any visitor.
- **The client** ([client.md](../get-started/client.md)): on such a 401 it drops the token (external mode: tries its refresh token first, and calls again once with the new one), then calls `client.onLoggedOut`. In cookie mode too, when it knows of a user ([client.md](../get-started/client.md#session-cookie-or-token)).

### A user's email address

Requests can't read `ub.users`. To show an address (the buyer of an order, the author of a comment), use `ub.user_email`. Your function doesn't need `SECURITY DEFINER`:

```sql
ub.user_email(user_id)            -- the logged-in user's own address; null for anyone else
ub.user_email(user_id, 'admin')   -- anyone's, when the caller has the role admin
```

It also answers outside a request (the backend's own account, a [job](../features/jobs.md) without a user). Otherwise it returns null, as it does for a user that doesn't exist. Inside your own `SECURITY DEFINER` function, the request's role still counts. The shop's order lines use it (`projects/shop/unobase/db/functions/R__2_030_orders.sql`). To send a user an email, `ub.send_email_to_user(user_id, …)` needs no address at all ([email.md](../features/email.md)).

### Request flow

```text
POST /api/rpc/list_my_projects
  1. Check the session: 401 without one      ← framework (but for @public)
  2. Take a connection from the pool         ← framework
  3. BEGIN                                   ← framework
  4. The role ub_caller and app.user_id,     ← framework
     for this transaction only
  5. Run fn.list_my_projects()           ← developer's SQL
     WHERE owner_id = ub.user_id()
     → the table's policy checks it again    ← developer's policy, the second lock
  6. COMMIT — role and user id wiped         ← framework
  7. Return JSON, connection back to pool    ← framework
```

Settings are **transaction-only** on purpose: connections are reused, and a setting that outlived the transaction could leak one user's identity into another user's request.

### Whose rows

**A function says whose rows it reads and changes.** It is ordinary SQL, in the function, where a reader sees it:

```sql
-- unobase/db/functions/R__2_010_list_my_projects.sql
CREATE OR REPLACE FUNCTION fn.list_my_projects()
RETURNS SETOF public.projects
LANGUAGE sql
STABLE
AS $$
  SELECT * FROM public.projects WHERE owner_id = ub.user_id()
$$;

-- unobase/db/functions/R__2_020_delete_project.sql: the id comes from the browser, so the owner is checked with it
CREATE OR REPLACE FUNCTION fn.delete_project(project_id uuid)
RETURNS boolean
LANGUAGE sql
AS $$
  WITH deleted AS (
    DELETE FROM public.projects WHERE id = project_id AND owner_id = ub.user_id() RETURNING 1
  )
  SELECT count(*) > 0 FROM deleted
$$;
```

- **Every id that comes from the browser** is checked with the owner, in reads, updates and deletes. Forgetting it is the mistake to look for in a review: the function works, for everyone's rows.
- **Never a `user_id` argument** for the caller: the browser would choose it. `ub.user_id()` comes from the session.
- **The same in code:** a custom endpoint's query has its `WHERE owner_id = ub.user_id()` too.

**A second lock, recommended: one simple policy** on each table that holds users' data, in the migration that creates it ([database-structure.md](../database/database-structure.md#policies-your-choice-and-the-recommended-way)). If a function forgets its `WHERE`, the policy still hides the others' rows:

```sql
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;

CREATE POLICY own_projects ON public.projects
  USING (owner_id = ub.user_id());
```

- **Optional:** the browser never queries a table, only your functions do, so what protects the rows is the function; but without row-level security nothing catches a forgotten `WHERE`. `unobase migrate` warns about each table without row-level security ([how to answer it](../database/database-structure.md#policies-your-choice-and-the-recommended-way)).
- **Keep it that simple.** Who may do what (a status, a role, a team's rules) reads better in the function than in policies, which run on every query and are hard to test. A policy that needs a join is a sign that the rule belongs to the function.
- **Not a lock in a `SECURITY DEFINER` function:** it runs as the tables' owner, which policies don't stop. There, the `WHERE` and the role check are all there is.

### Database accounts

| Account | Used for | RLS |
|---|---|---|
| **Owner** (e.g. `<project>_owner`) | Flyway migrations only (the migrate step, never the app; see [migrations.md](../database/migrations.md#accounts-and-credentials)) | Bypassed |
| **App login** (e.g. `<project>_app`) | `backend`'s connection pool; can only switch to the role below | — |
| **`ub_caller`** | Whoever makes a request: a visitor or a logged-in user | Applies |
| **`ub_reader`** | Your AI assistant, on your machine only ([`unobase mcp`](../get-started/cli.md#your-ai-assistant)): reads your tables, and the framework's without its secrets. No login has this role elsewhere | Applies |

### Rules

- **Functions run with the caller's rights** (`SECURITY INVOKER`, the PostgreSQL default), so the policies also apply inside them. `SECURITY DEFINER` (run with the owner's rights) is a rare, deliberate exception.
- **Custom endpoints** use the same mechanism through a framework helper: database work runs **as the current user** by default. Running **as system** (e.g. a webhook with no user) is an explicit opt-in, never the default.
- **Testing:** database tests call the functions as two users (e.g. "user A cannot see user B's projects") — no mocks. The demo's and the helpdesk's are tested with every policy switched off (`framework/packages/core/test/own-rows.it.ts`), so a policy can't hide a function that forgot its `WHERE`.

## Endpoints and sessions

The endpoints under `/api/auth` are [Better Auth's](https://better-auth.com/docs/authentication/email-password), as they are: use its client ([how to make it](../get-started/client.md#logging-in-better-auths-client)), its documentation, and [the components made for it](https://github.com/better-auth-ui/better-auth-ui).

```ts
await authClient.signUp.email({ email, password, name: 'Ada' });
await authClient.signIn.email({ email, password });
const { data: session } = await authClient.getSession(); // { user, session }, or null
await authClient.signOut();
```

Without the client:

| Endpoint | Action |
|---|---|
| `POST /api/auth/sign-up/email` `{email, password, name}` | Create an account and log in (`name`: `""` when you ask for none) |
| `POST /api/auth/sign-in/email` `{email, password}` | Log in |
| `POST /api/auth/sign-out` | Log out (deletes the session) |
| `GET /api/auth/get-session` | `{user, session}`, or `null`. The user: `id, email, emailVerified, name, image, twoFactorEnabled`, and their [`roles`](#roles) |
| `GET /api/auth/config` | The ways to log in that are on, for the login page (`client.authConfig()`) |

An error is `{code, message}`: `401 INVALID_EMAIL_OR_PASSWORD`. What Unobase adds to these endpoints: [better-auth.md](better-auth.md#what-unobase-adds). What users change on their account: [account.md](account.md).

- **Limits per address:** login attempts (`auth.rate-limit.login`) and accounts made or emails asked (`auth.rate-limit.signup`), a minute per address and route; past them, `429` ([login-server.md](login-server.md#limits-per-address)).
- **Wrong passwords:** 10 in a row lock the account's login by password for 15 minutes, from any address: `429 ACCOUNT_TEMPORARILY_LOCKED`, the right password too. As Better Auth does for the [second step](two-factor.md#logging-in-with-it); on with `auth.rate-limit.enabled`.
  - An email without an account is locked the same, so the answer doesn't tell which have one.
  - Only the password is locked: a code by email, a passkey and a login provider still work, and who is logged in stays so.
  - A right password starts the count again, and so do 15 minutes without a try. A new password (a reset link, an admin) ends the lock.
- Signup and login set an **`HttpOnly`, `SameSite=Lax` session cookie** (web apps) and also give the token in the **`set-auth-token` header**, for clients that send **`Authorization: Bearer <token>`** (mobile and others). It is signed, as the cookie is. The `token` in the JSON answers, here and in `get-session` or `list-sessions`, isn't: it names the session, for `revoke-session`, and gets a 401, so a script in the page can't take the session away. The session lasts 30 days after its last use, and so does the cookie.
  - **`rememberMe: false`** at the login: the session ends with the browser, and after a day at most. That is in Better Auth's cookies: with a Bearer token, it lasts as the others.
- **Another site's page can't log a visitor in** or act for them: a request with an `Origin` that is not one of your [apps](../get-started/configuration.md#the-apps)' gets `403 INVALID_ORIGIN`; outside `/api/auth`, its session cookie is ignored ([deployment.md](../deploy/README.md#b-the-api-on-its-own-origin)). Clients that aren't browsers send none.
- Session tokens are random (Better Auth's), stored in `ub.sessions` as given to the client ([why](better-auth.md#choices)). Passwords are hashed with **scrypt**: 8 to 128 characters.
- Default rules: `/api/auth/*`, the [`@public`](../get-started/backend.md#who-may-call-public) SQL functions, the [`publicRoutes`](../get-started/backend.md#your-routes-publicroutes) of your backend, public files and health are open; **everything else — the other SQL functions and custom endpoints included — requires login**.

## Email verification and password reset

Both are emails with a link: it opens the backend, which checks it and goes on to a page of your **frontend** (with several, [the app that asks](../features/email.md#a-different-email-for-each-app), by its name).

```ts
// The address is confirmed, then the browser is at /welcome (default: /)
await authClient.signUp.email({ email, password, name, callbackURL: '/welcome' });
await authClient.sendVerificationEmail({ email, callbackURL: '/welcome' }); // another link

// "Forgot password?": the link goes to /reset-password?token=… (default), whose form sends the new one
await authClient.requestPasswordReset({ email, redirectTo: '/reset-password' });
await authClient.resetPassword({ token, newPassword });
```

A path is a page of the frontend, on another origin than the backend too. A link that is wrong or too old goes to the same page with `?error=INVALID_TOKEN` or `TOKEN_EXPIRED`. The emails go out as background jobs, like every [email](../features/email.md).

- **Verification:** signup sends it. By default the user can log in before confirming: the app decides what an unconfirmed user may do, with `emailVerified` in the frontend and **`ub.email_verified()`** in SQL (policies, functions). With `auth.require-verified-email: true`, there is no session before the address is confirmed: signup returns the user without a token (and sets no cookie), and login answers `403 EMAIL_NOT_VERIFIED`, a [login provider's](social-login.md#an-address-not-confirmed) too. Signing up again sends a new link, and so does a login with the right password. **With another password, neither is kept:** the first signup, or this one, may be someone else's. Whichever link is opened then goes to your frontend's `/reset-password?token=…` page, and the password chosen there confirms the address. With an address that has a confirmed account, the answer is the same, and its owner gets an email that says so (`account_exists`).
- **Password reset:** the answer is the same whether an account has the address or not, so it reveals nothing. A reset logs out every session of the account, and also confirms the address (the link proved the user reads it). On an address never confirmed, it removes the [login providers](social-login.md) linked before, as a [login by code](passwordless.md#rules) does: whoever linked them may be someone else.
- **The links:** verification links last **24 hours**, reset links **1 hour** and work once. At most **one email of each kind a minute** per address, and **5 an hour** (with `auth.rate-limit.enabled`; a login by code starts the count again): past that, the same answer and no email. An email that couldn't leave before its link or code ends isn't sent.
- **Robots:** the limits are per address, so someone can still use up your mail provider's quota with many addresses. Better Auth's [captcha plugin](plugins.md#what-changes-in-your-app) stops them.
- [Customize the built-in emails](#email-texts) with your own wording and HTML, [in each user's language](../features/translations.md).

### Email texts

Change the [built-in emails](../features/email.md#built-in-emails) in `unobase.yaml`. Customize the subject, plain text or HTML for any message. Use `html-file` for your own HTML file or `html` for inline markup. With an `emails/translations/` folder, each user gets them [in their language](../features/translations.md).

Projects that render in SQL can define `ub.auth_email(kind, link, details)` in `unobase/db/functions/`. Return one row with a subject, plain text body and optional HTML. That row takes precedence over the worker template. Return no row to let the worker handle a kind. If the function fails or returns no body, the default text is sent, and the backend's log has a warning.

The SQL kinds are `verification`, `password_reset`, `email_login`, `passkey_added`, `provider_linked`, `two_factor_enabled`, `two_factor_disabled`, `recovery_code_used`, `account_exists`, `password_changed`, `email_change` and `account_deleted`.

`details` has the [templates' variables](../features/email.md#built-in-emails) as JSON: `to` and `locale` ([the user's](../features/translations.md#the-users-locale), null if your app never said) for all kinds, `code` for `email_login`, `passkeyName` for `passkey_added`, `providerName` for `provider_linked`, `codesLeft` for `recovery_code_used` and `newEmail` for `email_change`. For what a user asks for, `app` is [the app they asked from](../features/email.md#a-different-email-for-each-app), by its name.

```sql
-- unobase/db/functions/R__2_090_auth_email.sql
CREATE OR REPLACE FUNCTION ub.auth_email(kind text, link text, details jsonb)
RETURNS TABLE (subject text, body text, html text)
LANGUAGE sql
AS $$
    SELECT 'Welcome to Acme', 'Open this link: ' || link, NULL
    WHERE kind = 'verification'
    UNION ALL
    SELECT 'Your code', 'Your code is ' || (details ->> 'code'), NULL
    WHERE kind = 'email_login'
$$;
```

## Who may sign up

Anyone, unless your project has a rule: the function `ub.may_sign_up(email)`, asked before each new account. Only your company:

```sql
-- unobase/db/functions/R__2_091_may_sign_up.sql
CREATE OR REPLACE FUNCTION ub.may_sign_up(email text)
RETURNS boolean
LANGUAGE sql STABLE
AS $$
    SELECT email LIKE '%@company.com'
$$;
```

Or only by invitation, with a table of yours:

```sql
CREATE OR REPLACE FUNCTION ub.may_sign_up(email text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
    SELECT EXISTS (SELECT 1 FROM public.invitations i WHERE i.email = may_sign_up.email)
$$;
```

- **However they come:** with a password, a [code by email](passwordless.md) or a [login provider](social-login.md), and through Better Auth's [plugins](plugins.md). The answer is `403 SIGNUP_NOT_ALLOWED`, "This address can't sign up here"; from a provider, the app's login page with `?error=SIGNUP_NOT_ALLOWED`.
- **An address isn't theirs until it is confirmed.** Anyone can type `boss@company.com`. With a rule on the address, set `auth.require-verified-email: true`: no session before they open the link.
- **`email` is in lower case,** and null for who gives none: a [guest](plugins.md#guests), some providers. To let them in: `email IS NULL OR …`.
- **Only `true` lets in.** A null refuses, and so does an error in your function, which the backend's log tells.
- **It answers, and changes nothing.** One signup may ask it more than once, and a code by email asks it before there is any account: don't count or mark an invitation as used in it. `STABLE` makes PostgreSQL refuse such a change.
- **Only new accounts are asked.** Who has one keeps logging in, and may [change their address](account.md). To put someone out, [ban them](../features/admin.md#the-users). An admin makes an account for anyone ([your team's](../features/admin.md#accounts-for-your-team)), and so does your SQL.
- **A code by email isn't sent** to an address that may not sign up. The page's answer is the same, as for an unknown address with `auth.email-login.signup: false`.
- **`SELECT false`** closes the signups. In [external mode](external-auth.md), the login server decides.

Tested in `framework/packages/auth/test/signup-rule.it.ts`.

## Roles

App roles, such as `admin` or `moderator`: a user has any number of them, in `ub.users.role`, Better Auth's own field (`admin,user`). A new user has one, `user`, Better Auth's default. They are **not PostgreSQL roles**: every request still runs as `ub_caller`, and the functions and policies check the app role.

- **Given in SQL**: a seed, a migration, psql, or a `SECURITY DEFINER` function of the project that checks who may call it. Or by an admin, from your app's pages ([admin.md](../features/admin.md#the-users)), but for `read_tables`, which opens [every table](../features/admin.md#the-tables). Never by the user: requests can't write `ub.users`, and signing up with a role is refused.

  ```sql
  SELECT ub.grant_role(id, 'admin') FROM ub.users WHERE email = 'me@example.com';
  SELECT ub.revoke_role(id, 'admin') FROM ub.users WHERE email = 'me@example.com';
  ```

  On your machine: `npx unobase compose exec postgres psql`, in the Unobase folder ([your first admin](../get-started/first-table.md#in-the-database)).

- **A function for one role** starts with `ub.has_role_or_throw`. Without the role, the caller gets a 403 `forbidden`, "This needs the admin role":

  ```sql
  PERFORM ub.has_role_or_throw('admin');  -- LANGUAGE plpgsql
  SELECT ub.has_role_or_throw('admin');   -- LANGUAGE sql
  ```

  **Always a statement of its own**, never inside a `WITH`: PostgreSQL doesn't run a `WITH` that nothing reads, and the function would be open to every logged-in user.

  It is checked whoever calls the function: `/api/rpc`, your backend or another function. Your backend's own account (`asSystem`) has no roles: it is refused too. In a `@public` function, a visitor gets the 403 as well (`ub.hasRoleOrThrow` in Node answers them 401).

- **A condition or a policy** uses `ub.has_role` (`ub.roles()` gives the list):

  ```sql
  CREATE POLICY moderators_see_all ON public.posts FOR SELECT USING (ub.has_role('moderator'));
  ```

- **Checked in code** for custom endpoints: `ub.hasRoleOrThrow('admin')`, the same check: 401 when not logged in, 403 `forbidden` without the role. `ub.hasRole('admin')` only answers yes or no, for a condition.
- **Shown to the frontend:** `roles`, a list, in the session's user (`getSession()`), to show or hide parts of the page. That is only for display: the backend and SQL check again.
- Role names are lowercase words (`^[a-z][a-z0-9_]*$`). A new role is seen at once, even by sessions already open.
- **In [external mode](external-auth.md#roles)**, the same, or the access token's with `auth.external.roles-claim`: the backend sets `app.roles` for the transaction, and the same `ub.has_role()` reads it. A project route passes them to SQL with `ub.db.transaction(work)`.
- **Demo:** `admin_overview` (`unobase/db/functions/R__2_100_admin.sql`) is for admins only, and the frontend shows an "Admin" card to admins. The local seed (`unobase/db/seeds/local/R__4_010_admin.sql`, `UB_ENV=local` only) creates `admin@demo.localhost` (password `correct-horse-battery`) with the `admin` role.

