# Authentication

> Status: built, in both backends — email and password, with email verification and password reset. Next: roles (see [Later](#later)).

See also: [architecture.md](architecture.md) · [backend.md](backend.md) · [database-structure.md](database-structure.md)

## Decisions

- **Built into the framework:** users are stored in the project's own database; `backend` handles signup and login. No external auth service.
- **Email + password only** for now.
- **Auth tables live in their own `auth` schema**, separate from the project's other tables.
- **The developer owns the auth tables:** they are normal migrations in the project and can be changed freely.

## Auth tables

When a project is created, the framework adds a starting migration for the auth tables to the project's `db/migrations/` folder:

```text
<project>/db/migrations/
└── V1__create_auth.sql     (creates the auth schema and its tables)
```

From then on it is a regular project migration: the developer can add columns, add tables, or change it through new migrations, like any other table.

| Table | Purpose |
|---|---|
| `auth.users` | Email, password hash, created date, `email_verified_at` (when the address was confirmed) |
| `auth.sessions` | Logged-in sessions — allows logout |
| `auth.tokens` | The tokens of the links sent by email (verification, password reset): hashed, single use, with an expiry (`V12__auth_email_verification.sql`) |

Project tables can reference users:

```text
private.projects.owner_id  →  auth.users.id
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
   auth.user_id()   -- current user's id, or NULL if not logged in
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
  USING (owner_id = auth.user_id());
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
| `GET /auth/me` | Current user: `{id, email, emailVerified}` |
| `POST /auth/verify-email` `{token}` | Confirm the email address (the link of the verification email) |
| `POST /auth/resend-verification` | Send the verification email again (logged in) |
| `POST /auth/forgot-password` `{email}` | Email a password reset link |
| `POST /auth/reset-password` `{token, password}` | Choose a new password (the link of the reset email) |

- Signup and login set an **`HttpOnly`, `SameSite=Strict` session cookie** (web apps) and also return the token in the body, for clients that send **`Authorization: Bearer <token>`** (mobile and others).
- Session tokens are random; only their **SHA-256 hash** is stored in `auth.sessions`. Passwords are hashed with **bcrypt**.
- Default rules: signup/login/logout, the three link endpoints (verify-email, forgot-password, reset-password), `/rpc/**` and health are open (PostgreSQL decides `anon` vs `authenticated`); **everything else — including custom endpoints — requires login**. A project can replace these rules with its own Spring Security configuration.

## Email verification and password reset

Both are emails with a link to the **frontend**: `UB_APP_URL` + `/verify-email?token=…` or `/reset-password?token=…`. The frontend's page reads the token and calls the backend (the demo's `app.ts` does both; the [client](client.md) has `auth.verifyEmail(token)` and `auth.resetPassword(token, password)`). The emails go out as background jobs, like every [email](email.md).

- **Verification:** signup sends it. By default the user can log in before confirming: the app decides what an unconfirmed user may do, with `emailVerified` (`/auth/me`) in the frontend and **`auth.email_verified()`** in SQL (policies, functions). With `UB_AUTH_REQUIRE_VERIFIED_EMAIL=true`, there is no session before the address is confirmed: signup returns the user without a token (and sets no cookie), and login answers `403 email_not_verified`.
- **Password reset:** `forgot-password` always answers 204, whether an account has the address or not, so it reveals nothing. A reset logs out every session of the account, and also confirms the address (the link proved the user reads it).
- **Tokens:** random, only their SHA-256 is stored (`auth.tokens`), single use. Verification links last **24 hours**, reset links **1 hour**. At most **one email of each kind a minute** per account (`resend-verification` answers `429 too_many_requests`; `forgot-password` silently sends nothing). A verification link counts only for the address it was sent to.
- **The emails' text** is in SQL, in the project: `auth.send_verification_email` and `auth.send_password_reset_email` (`db/functions/R__1_025_auth_emails.sql`). Change the wording, add HTML or translate them there.

## Later

- **Next: roles** beyond `anon` and `authenticated` (e.g. `admin`): giving them to users, and using them in RLS policies and functions.
- Other login methods (e.g. Google), maybe.
