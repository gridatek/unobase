# Authentication

> Status: built, in both backends — email and password, with email verification, password reset and app roles (e.g. `admin`).

See also: [architecture.md](architecture.md) · [backend.md](backend.md) · [database-structure.md](database-structure.md) · [social-login.md](social-login.md) (Google, Facebook…: design) · [passwordless.md](passwordless.md) (email link or code, passkeys: design) · [two-factor.md](two-factor.md) (design) · [external-auth.md](external-auth.md) (accounts in Keycloak, shared by several apps: design)

## Decisions

- **Built into the framework:** users are stored in the project's own database; `backend` handles signup and login. No external auth service.
- **Email + password only** for now.
- **Auth tables live in their own `ub_auth` schema**, separate from the project's other tables.
- **The framework owns the auth tables:** they are framework migrations ([migrations.md](migrations.md#the-frameworks-sql)), updated with the framework. The project keeps its own data about users in its own tables (a `profiles` table, for example), and changes the emails' text through a hook ([Email texts](#email-texts)).

## Auth tables

The auth tables come with the framework's SQL (`framework/sql/migrations/`), applied before the project's `db/`:

| Table | Purpose |
|---|---|
| `ub_auth.users` | Email, password hash, created date, `email_verified_at` (when the address was confirmed) |
| `ub_auth.sessions` | Logged-in sessions — allows logout |
| `ub_auth.user_roles` | The users' app roles (`user_id`, `role`), e.g. `admin`: see [Roles](#roles) (`V8__create_user_roles.sql`) |
| `ub_auth.tokens` | The tokens of the links sent by email (verification, password reset): hashed, single use, with an expiry (`V7__auth_email_verification.sql`) |

Project tables can reference users:

```text
private.projects.owner_id  →  ub_auth.users.id
```

## Passing the user to PostgreSQL

SQL functions are **exposed automatically** (like Supabase): the developer only writes SQL functions and RLS policies. On every call, the framework tells PostgreSQL who the user is, so RLS can filter rows per user. The developer writes no code for this.

### Why it is needed

`backend` connects to PostgreSQL with **one** database account and a pool of connections shared by all users. Without extra steps, PostgreSQL sees every query as coming from `backend`, not from a specific user.

### What the framework sets on each request

1. **Identity** — the user's id, stored in a setting that lasts only for the current transaction:

   ```sql
   SELECT set_config('app.user_id', '<user-uuid>', true);  -- true = this transaction only
   ```

   SQL functions and policies read it with a helper provided by the framework:

   ```sql
   ub_auth.user_id()   -- current user's id, or NULL if not logged in
   ```

2. **Database role** — limits what the request may do:

   ```sql
   SET LOCAL ROLE authenticated;   -- or: anon, if not logged in
   ```

   Needed because the account that **owns** the tables bypasses RLS entirely. `anon` and `authenticated` have limited rights, so RLS always applies.

### Request flow

```text
POST /rpc/list_my_projects
  1. Check the session                       ← framework (Spring Security)
  2. Take a connection from the pool         ← framework
  3. BEGIN                                   ← framework
  4. SET LOCAL ROLE authenticated            ← framework
  5. set_config('app.user_id', ..., true)    ← framework
  6. Run public.list_my_projects()           ← developer's SQL
     → RLS keeps only the user's rows        ← developer's policy
  7. COMMIT — role and user id wiped         ← framework
  8. Return JSON, connection back to pool    ← framework
```

Settings are **transaction-only** on purpose: connections are reused, and a setting that outlived the transaction could leak one user's identity into another user's request.

### Example — what the developer writes

```sql
-- db/functions/R__1_010_list_my_projects.sql
CREATE OR REPLACE FUNCTION public.list_my_projects()
RETURNS SETOF private.projects
LANGUAGE sql
AS $$
  SELECT * FROM private.projects;   -- no "WHERE owner = ..." needed
$$;
```

```sql
-- db/policies/R__2_010_projects.sql
ALTER TABLE private.projects ENABLE ROW LEVEL SECURITY;

CREATE POLICY own_projects ON private.projects
  USING (owner_id = ub_auth.user_id());
```

### Database accounts

| Account | Used for | RLS |
|---|---|---|
| **Owner** (e.g. `<project>_owner`) | Flyway migrations only (the migrate step, never the app; see [migrations.md](migrations.md#accounts-and-credentials)) | Bypassed |
| **App login** (e.g. `<project>_app`) | `backend`'s connection pool; can only switch to the roles below | — |
| **`authenticated`** | Logged-in users | Applies |
| **`anon`** | Not logged in | Applies |

### Rules

- **Functions run with the caller's rights** (`SECURITY INVOKER`, the PostgreSQL default), so RLS also applies inside them. `SECURITY DEFINER` (run with the owner's rights) is a rare, deliberate exception.
- **Custom Java endpoints** use the same mechanism through a framework helper: database work runs **as the current user** by default. Running **as system** (e.g. a webhook with no user) is an explicit opt-in, never the default.
- **Testing:** database tests set the same role and user id to check policies (e.g. "user A cannot see user B's projects") — no mocks.

## Endpoints and sessions

| Endpoint | Action |
|---|---|
| `POST /auth/signup` `{email, password}` | Create an account and log in |
| `POST /auth/login` `{email, password}` | Log in |
| `POST /auth/logout` | Log out (deletes the session) |
| `GET /auth/me` | Current user: `{id, email, emailVerified, roles}` |
| `POST /auth/verify-email` `{token}` | Confirm the email address (the link of the verification email) |
| `POST /auth/resend-verification` | Send the verification email again (logged in) |
| `POST /auth/forgot-password` `{email}` | Email a password reset link |
| `POST /auth/reset-password` `{token, password}` | Choose a new password (the link of the reset email) |

- Signup and login set an **`HttpOnly`, `SameSite=Strict` session cookie** (web apps) and also return the token in the body, for clients that send **`Authorization: Bearer <token>`** (mobile and others).
- Session tokens are random; only their **SHA-256 hash** is stored in `ub_auth.sessions`. Passwords are hashed with **bcrypt**.
- Default rules: signup/login/logout, the three link endpoints (verify-email, forgot-password, reset-password), `/rpc/**` and health are open (PostgreSQL decides `anon` vs `authenticated`); **everything else — including custom endpoints — requires login**. A project can replace these rules with its own Spring Security configuration.

## Email verification and password reset

Both are emails with a link to the **frontend**: `UB_APP_URL` + `/verify-email?token=…` or `/reset-password?token=…`. The frontend's page reads the token and calls the backend (the demo's `app.ts` does both; the [client](client.md) has `auth.verifyEmail(token)` and `auth.resetPassword(token, password)`). The emails go out as background jobs, like every [email](email.md).

- **Verification:** signup sends it. By default the user can log in before confirming: the app decides what an unconfirmed user may do, with `emailVerified` (`/auth/me`) in the frontend and **`ub_auth.email_verified()`** in SQL (policies, functions). With `UB_AUTH_REQUIRE_VERIFIED_EMAIL=true`, there is no session before the address is confirmed: signup returns the user without a token (and sets no cookie), and login answers `403 email_not_verified`.
- **Password reset:** `forgot-password` always answers 204, whether an account has the address or not, so it reveals nothing. A reset logs out every session of the account, and also confirms the address (the link proved the user reads it).
- **Tokens:** random, only their SHA-256 is stored (`ub_auth.tokens`), single use. Verification links last **24 hours**, reset links **1 hour**. At most **one email of each kind a minute** per account (`resend-verification` answers `429 too_many_requests`; `forgot-password` silently sends nothing). A verification link counts only for the address it was sent to.
- **The emails' text** is the framework's (`ub_auth.send_verification_email` and `ub_auth.send_password_reset_email`, in `framework/sql/functions/R__1_025_auth_emails.sql`), unless the project gives its own: see [Email texts](#email-texts).

### Email texts

To change the wording, add HTML or translate, the project defines the hook `private.auth_email(kind, link)` in its `db/functions/`. It returns one row, `(subject, body, html)`, for each kind it handles (`verification` or `password_reset`); `html` may be null (plain text only). For a kind with no row, or without the hook, the framework's text is sent. Both backends send the same emails, since this runs in SQL.

```sql
-- db/functions/R__1_090_auth_email.sql
CREATE OR REPLACE FUNCTION private.auth_email(kind text, link text)
RETURNS TABLE (subject text, body text, html text)
LANGUAGE sql
AS $$
    SELECT 'Bienvenue ! Confirmez votre adresse', 'Ouvrez ce lien : ' || link, NULL
    WHERE kind = 'verification'
$$;
```

## Roles

App roles, such as `admin` or `moderator`: a user has any number of them, in `ub_auth.user_roles`. They are **not PostgreSQL roles**: requests still run as `anon` or `authenticated`, and the functions and policies check the app role.

- **Given from SQL only**, never through an endpoint: a seed, a migration, psql, or a `SECURITY DEFINER` function of the project that checks who may call it. Request roles can't write `ub_auth.user_roles`.

  ```sql
  SELECT ub_auth.grant_role(id, 'admin') FROM ub_auth.users WHERE email = 'me@example.com';
  SELECT ub_auth.revoke_role(id, 'admin') FROM ub_auth.users WHERE email = 'me@example.com';
  ```

- **Checked in SQL** with `ub_auth.has_role('admin')` (and `ub_auth.roles()`, the list), in functions and RLS policies:

  ```sql
  IF NOT ub_auth.has_role('admin') THEN
      RAISE EXCEPTION 'Only admins can see the overview' USING ERRCODE = '42501';  -- 403 forbidden
  END IF;
  ```

  ```sql
  CREATE POLICY moderators_see_all ON private.posts FOR SELECT USING (ub_auth.has_role('moderator'));
  ```

- **Checked in code** for custom endpoints: `CurrentUser.requireRole("admin")` in Java, `requireRole(c, 'admin')` in Node; both answer 401 when not logged in and 403 `forbidden` without the role.
- **Shown to the frontend:** `roles` in `/auth/me` (and in the user of signup and login), to show or hide parts of the page. That is only for display: the backend and SQL check again.
- Role names are lowercase words (`^[a-z][a-z0-9_]*$`). A new role is seen at once, even by sessions already open.
- **Demo:** `admin_overview` (`db/functions/R__1_100_admin.sql`) is for admins only, and the frontend shows an "Admin" card to admins. The local seed (`db/seeds/local/R__4_010_admin.sql`, `UB_ENV=local` only) creates `admin@demo.localhost` (password `correct-horse-battery`) with the `admin` role.

## Later

- Other login methods (e.g. Google), maybe.
