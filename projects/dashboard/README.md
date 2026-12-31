# angular

An Angular app on Unobase, with **settings and admin pages of its own**, made with
[semantic components](https://www.semantic-components.com). An example project: copy what you need into your app.

- **Its accounts** (`frontend/src/app/account/`): sign up, log in, a forgotten password, with
  [Better Auth's own client](../../docs/get-started/client.md#logging-in-better-auths-client).
- **Its settings page** at `/settings` (`frontend/src/app/settings/`): the user's name,
  [email address, password, devices](../../docs/auth/account.md) and account deletion,
  [two-factor](../../docs/auth/two-factor.md) and [passkeys](../../docs/auth/passwordless.md#passkeys). The login page asks for
  the second step, or takes a passkey.
- **Its login providers** (`account/providers.ts`, `settings/login-providers.ts`): a button for each one you
  [turn on](../../docs/auth/social-login.md#providers), and the settings link and unlink them. None is on here.
- **Its admin pages** at `/admin`, for the `admin` role (`frontend/src/app/admin/`): on this machine, log in as
  `admin@dashboard.localhost`, password `correct-horse-battery`.
  - **Users:** search, create, ban, end a session, set a password, act as them, delete: Better Auth's admin endpoints. Make
    one an admin: Unobase's.
  - **Overview, jobs, emails, files:** Unobase's, at `/api/admin` ([admin.md](../../docs/features/admin.md#the-admin-api)):
    100 at a time, with a search, and all the failed jobs or emails run again at once. The overview opens those that failed
    (`/admin/jobs?status=failed`).
  - **A session that ends elsewhere** (logged out, banned, too old): the first refused call shows the login, then the same page
    (`session.ts`).
  - The backend has the `admin()` feature: the endpoints. It checks each call; the frontend only hides the pages from the others, who never load them.
- **Each user's notes and files:** SQL functions and a table's policies (`unobase/db`), and the
  [storage](../../docs/features/storage.md).
- **A nightly job** deletes the accounts never confirmed after 30 days (`unobase/db/functions/R__2_020_unconfirmed_accounts.sql`).
- **One address:** the frontend's dev server forwards `/api` to the backend (`frontend/proxy.conf.json`).

## Run it

```bash
npx nx dev dashboard-backend     # the services in Docker, the migrations, then the backend
npx nx serve dashboard-frontend  # the frontend, in another terminal
```

- The page: http://localhost:10700
- API: http://localhost:10701, its documentation at http://localhost:10700/api/docs
- The emails (Mailpit): http://localhost:10705

Its browser tests, with both running:

```bash
E2E_MAILPIT_URL=http://localhost:10705 npx nx run dashboard-e2e:e2e
```
