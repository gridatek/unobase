# dashboard

The dashboard of **one project and its environments**: how it is doing, its users, its jobs, its emails and its files, in
local, staging and production. An Angular app on [the admin's routes](../../docs/features/admin.md), made with
[semantic components](https://www.semantic-components.com). `frontend/` is the dashboard, to copy into your project;
`backend/` and `unobase/` are a small project for it to show, with a table and its SQL functions.

- **Its environments:** in `frontend/src/app/environments.ts`, the only file to change in yours.

  ```ts
  export const project = 'Shop';
  export const environments: Environment[] = [
    { name: 'local', url: 'http://localhost:10700' },
    { name: 'staging', url: 'https://admin.staging.example.com' },
    { name: 'production', url: 'https://admin.example.com', careful: true },
  ];
  ```

  - **Each one serves its own dashboard**, on its own backend ([where](../../docs/features/admin.md#the-pages)). The sidebar's
    links open the same page in another one. Each keeps its own login and its own admins: an admin in staging is nobody in
    production.
  - **Which one it is** stays at the top of every page, in red where it is `careful`. An address missing from the list is in
    red too, with its own name.
- **A project whose users log in elsewhere** ([external mode](../../docs/auth/external-auth.md)): `external = true` in the same
  file. The [shop](../shop) and the [helpdesk](../helpdesk) have this dashboard too, with `environments.shop.ts` and
  `environments.helpdesk.ts` in its place ([below](#the-dashboards-of-the-shop-and-the-helpdesk)).
  - **No login page of its own:** it opens the company's, and comes back logged in, at once for who is logged in there
    already.
  - **The users** are those who logged in once, each with a switch that makes them an admin of this project. Their
    passwords and bans are at the company's login, and so is one's own account: no page for it here.
- **Its pages** (`frontend/src/app/admin/`), for the `admin` role: on this machine, log in as `admin@dashboard.localhost`,
  password `correct-horse-battery`.
  - **Overview:** the counts, the version of Unobase and the last migration. It opens the jobs that failed and the emails not
    sent (`/jobs?status=failed`).
  - **Users:** search, create, ban, end a session, set a password, act as them, delete: Better Auth's admin endpoints. Make
    one an admin: Unobase's.
  - **Jobs, emails, files:** Unobase's, at `/api/admin` ([admin.md](../../docs/features/admin.md#the-admin-api)): 100 at a
    time, with a search, and all the failed jobs or emails run again at once.
  - **Tables:** the rows of the project's own tables, everyone's or as a user or a visitor sees them, only to read. For an admin
    with the `read_tables` role too, which [only SQL gives](../../docs/features/admin.md#the-tables); the one of this machine
    has it.
  - The backend checks each call. The frontend only hides these pages from the others, who never load them.
- **The login** (`frontend/src/app/account/`), with
  [Better Auth's own client](../../docs/get-started/client.md#logging-in-better-auths-client): a forgotten password, the second
  step, a passkey, and a button for each [login provider](../../docs/auth/social-login.md#providers) you turn on. None is on
  here. Nobody signs up in a dashboard: an admin creates the accounts, or gives the role to a user of the app.
- **My account**, at `/account` (`frontend/src/app/my-account/`), also for a user who isn't an admin: the name,
  [email address, password, devices](../../docs/auth/account.md) and account deletion,
  [two-factor](../../docs/auth/two-factor.md), [passkeys](../../docs/auth/passwordless.md#passkeys) and the linked login
  providers.
- **A session that ends elsewhere** (logged out, banned, too old): the first refused call shows the login, then the same page
  (`session.ts`).
- **A nightly job** deletes the accounts never confirmed after 30 days
  (`unobase/db/functions/R__2_020_unconfirmed_accounts.sql`).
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

## The dashboards of the shop and the helpdesk

With [`accounts`](../accounts) and the project's own backend running:

```bash
npx nx serve dashboard-frontend --configuration=shop      # http://localhost:10308
npx nx serve dashboard-frontend --configuration=helpdesk  # http://localhost:10408
```

Log in as `admin@accounts.localhost`, password `correct-horse-battery`: an admin of both, by their local seeds. What each project
needed for it: a `dashboard` in the `apps` of its `unobase.yaml`, and this address in its app's on accounts (`ub.register_client`). Their tests are
in [`company-e2e`](../company-e2e) (`tests/dashboards.spec.ts`). [`meta-dashboard`](../meta-dashboard) lists them on one page.
