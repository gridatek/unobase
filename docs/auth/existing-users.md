# Bring the users you already have

> Status: built. Your app's users, copied in SQL with their passwords. They log in as before: no email, nothing to choose again.

See also: [authentication.md](authentication.md) · [account.md](account.md) · [migrations.md](../database/migrations.md) · [Coming from Supabase](../get-started/supabase.md#coming-from-supabase)

A password is never stored, only its hash, and each app has its own kind: bcrypt in Laravel, Rails and Supabase, for example. Unobase's is [Better Auth's](better-auth.md#database). So you copy the hashes as they are, and give `auth()` the function that checks them. At a user's first login, theirs becomes Unobase's.

## 1. Copy them

For an app whose users are in the same database, in a [migration](../database/migrations.md) of yours. Here, `public.users` has a `password_hash`, and a `confirmed_at` once the address is confirmed:

```sql
-- unobase/db/migrations/V8__existing_users.sql
ALTER TABLE public.users ADD COLUMN user_id uuid UNIQUE DEFAULT gen_random_uuid();

INSERT INTO ub.users (id, name, email, email_verified, created_at)
SELECT user_id, coalesce(name, ''), lower(email), confirmed_at IS NOT NULL, created_at
FROM public.users;

INSERT INTO ub.accounts (account_id, provider_id, user_id, password, updated_at)
SELECT user_id::text, 'credential', user_id, password_hash, now()
FROM public.users
WHERE password_hash <> '';

ALTER TABLE public.users ADD FOREIGN KEY (user_id) REFERENCES ub.users (id);
```

- **Your ids stay.** Your tables keep pointing to `public.users`, whose new `user_id` says who it is: `WHERE user_id = ub.user_id()`. When your ids are already `uuid`s, use them for `ub.users` too, without the new column.
- **`email_verified` is what your app knows.** An address nobody confirmed must stay `false`: with `true`, whoever signed up with someone else's address would own it. Your app never asked? `false` for everyone.
- **In lowercase:** a login looks for the address so. Two users whose addresses differ only by their capitals are refused by the migration: choose one first.
- **Who logs in with Google or another provider** needs no password, and nothing more: at their next login, the provider is [linked](social-login.md#linking-accounts) to the user with the same confirmed address.

## 2. Say how to check their passwords

For bcrypt, with the [`bcrypt`](https://www.npmjs.com/package/bcrypt) package (`npm install bcrypt`):

```ts
import bcrypt from 'bcrypt';

auth({
  // PHP writes $2y$ for what the others call $2b$.
  verifyOldPassword: ({ hash, password }) => bcrypt.compare(password, hash.replace(/^\$2y\$/, '$2b$')),
}),
```

It is called for the hashes that aren't Unobase's, until each is replaced. It answers `true` or `false`, and you write what your app did: argon2 with its package, a secret added to the password (Devise's `pepper`)…

- **A few at a time,** as [every password](../deploy/README.md#under-load), so that logins don't slow the other calls. The `bcrypt` package works beside them. It has compiled code, which an app [built into one folder](../deploy/README.md#one-folder-the-pages-and-the-api-together) can't take: use `bcryptjs` there, the same line, which stops the other calls for the time of a check (less than a tenth of a second, more with a higher cost).
- **A refused password login waits until the next whole second** from the start of the request. This reduces timing differences between password checks. Slow checks or a busy server can still take several seconds.

## 3. Later

How many didn't come back yet:

```sql
SELECT count(*) FROM ub.accounts WHERE provider_id = 'credential' AND password !~ '^[0-9a-f]{32}:[0-9a-f]{128}$';
```

At zero, or when you have waited long enough, remove `verifyOldPassword`, and the hashes that are left. Those users choose a new password with "forgot password":

```sql
DELETE FROM ub.accounts WHERE provider_id = 'credential' AND password !~ '^[0-9a-f]{32}:[0-9a-f]{128}$';
```

## From Supabase

Its users are in another database. `psql` copies them through two files, keeping their ids. Use a private working directory outside your repository. The files contain personal data and password hashes.

```bash
psql "$SUPABASE_URL" -c "\copy (SELECT id, coalesce(raw_user_meta_data ->> 'full_name', raw_user_meta_data ->> 'name', ''), lower(email), email_confirmed_at IS NOT NULL, created_at FROM auth.users WHERE email <> '' AND deleted_at IS NULL AND NOT is_sso_user) TO users.csv CSV"
psql "$SUPABASE_URL" -c "\copy (SELECT id, 'credential', id, encrypted_password, now() FROM auth.users WHERE email <> '' AND deleted_at IS NULL AND NOT is_sso_user AND encrypted_password <> '') TO passwords.csv CSV"

psql "$DATABASE_URL" -c "\copy ub.users (id, name, email, email_verified, created_at) FROM users.csv CSV"
psql "$DATABASE_URL" -c "\copy ub.accounts (account_id, provider_id, user_id, password, updated_at) FROM passwords.csv CSV"
rm users.csv passwords.csv
```

`$DATABASE_URL` is the account of your migrations. Then `verifyOldPassword`, as above: Supabase's hashes are bcrypt.

Not copied: guests, users without an address (a phone number only), those of a company's single sign-on, authenticator apps and passkeys.

## How it works

- **Nothing is sent, and no rule is asked** ([who may sign up](authentication.md#who-may-sign-up)): you write in the tables yourself.
- **The hash is replaced** once the password is right, wherever it is asked: at a login, or to change it. Two logins at the same moment, or a new password meanwhile, don't undo each other.
- **The sessions of the other app aren't kept:** everyone logs in once.
- **Tests:** `framework/packages/auth/test/existing-users.it.ts`, with the SQL of this page.
