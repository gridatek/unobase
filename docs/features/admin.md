# Admin

> Status: built — the admin's routes, for one project, in any mode. The pages are your app's; `projects/dashboard` has them all, to copy.

The framework keeps state of its own in every project: users and their roles, background jobs, emails, schedules,
files. The admin feature gives your app the routes to see it and to fix what isn't fine, without writing queries. It has
no page: an admin is part of your app, in your framework and your design.

```ts
import { admin } from '@unobase/admin';

const ub = await mountUnobase(app, { features: [auth(), rpc(), jobs(), email(), admin()] });
```

| For | Routes | Called with |
|---|---|---|
| **The users:** ban, sessions, passwords, roles… | Better Auth's, `/api/auth/admin/*` ([below](#the-users)) | Better Auth's own client |
| **Everything else:** jobs, emails, schedules, files, the counts | Unobase's, `/api/admin/*` ([below](#the-admin-api)) | Unobase's client: `client.get('/api/admin/overview')` |

Without `admin()`, both answer 404.

**The admin's role:** both are for a logged-in user with the `admin` role, in dev mode too. Not logged in: 401; without the role: 403. Give it like any other ([authentication.md](../auth/authentication.md#roles)):

```sql
SELECT ub.grant_role(id, 'admin') FROM ub.users WHERE email = 'me@example.com';
```

With [two-factor required](../auth/two-factor.md#requiring-it) for admins, once they passed it.

## The pages

Two examples, to copy or to learn from:

- **`projects/dashboard`:** every page, in Angular with [semantic components](https://www.semantic-components.com): the overview, the users and all that is done with them, the jobs and their schedules, the emails, the files, and the rows of [your tables](#the-tables) (`frontend/src/app/admin/`). It is an app apart, for a project and [its environments](#one-dashboard-for-the-environments).
- **`projects/react`:** [Better Auth UI](https://github.com/better-auth-ui/better-auth-ui)'s own page for the users, unchanged (`/admin/users`).

The routes check each call. Your frontend only hides the pages from the others: read the roles in `getSession()`'s `user.roles`, and load the pages when `admin` is one of them.

**An admin at another address** (`admin.example.com`): a second frontend, on the same backend. It is one more [app](../get-started/configuration.md#the-apps) in `unobase.yaml`, with its `config.json`, and in external mode its return address at the login server: on a Unobase one, `ub.register_client`'s `redirect_uris` and `post_logout_redirect_uris`.

### One dashboard for the environments

`projects/dashboard` is made for this: copy its `frontend/` into your project, and write your environments in `src/app/environments.ts`.

```ts
export const environments: Environment[] = [
  { name: 'local', url: 'http://localhost:10700' },
  { name: 'staging', url: 'https://admin.staging.example.com' },
  { name: 'production', url: 'https://admin.example.com', careful: true },
];
```

- **The same build in each,** at the address you wrote, on that environment's own backend: nothing to open between them. The sidebar opens the same page in another one.
- **Its own login, its own admins:** an admin in staging is nobody in production.
- **Which one it is** stays at the top of every page, in red where it is `careful`. An address missing from the list is in red too.
- **In [external mode](../auth/external-auth.md),** write `external = true` in the same file: the dashboard opens the company's login, without asking who is logged in there already, and its users page has the roles alone. `projects/shop` and `projects/helpdesk` use it this way, with one login for both.

### The dashboards of several projects

`projects/meta-dashboard` lists them on one page, with one login: each project, with a link to its dashboard in each environment. Optional: each dashboard works without it.

- **One login:** the page and the dashboards log in on the same [login server](../auth/login-server.md). A project with its own users is in the list too, and asks for its own login.
- **A user sees the projects they were given,** and an admin of the page sees them all. The link opens the dashboard; the project still says who its admins are.
- **The list is written with SQL,** in the page's own database: names, addresses and who sees them, never the projects' data or keys.

## The users

What an admin does with them is Better Auth's [admin plugin](https://better-auth.com/docs/plugins/admin), on in every backend that has accounts. Call it with Better Auth's own client:

```ts
import { adminClient } from 'better-auth/client/plugins';

const authClient = createAuthClient({ ...client.authOptions, plugins: [adminClient()] });
await authClient.admin.banUser({ userId, banReason: 'Spam', banExpiresIn: 7 * 24 * 60 * 60 });
```

| Action | What happens |
|---|---|
| **Ban**, for a time or until lifted | Logged out everywhere at once: open pages, realtime connections, the apps of a [login server](../auth/login-server.md) (those without back-channel logout: within 5 minutes). Every login is refused, on every backend of the project (`BANNED_USER`) |
| **End a session**, or all | The same, without the ban |
| **Create a user** | With a password, or without: they choose one with "forgot password" |
| **Set a password** | The user gets the `password-changed` email; reset links asked before stop working. Their sessions stay: end them too if someone else has the account |
| **Delete** | As when the user does it ([account.md](../auth/account.md#deleting-the-account)): refused with `ACCOUNT_IN_USE` while a table of yours keeps them; their files go; an email says it is done |
| **Act as a user** | The admin's browser becomes that user, for SQL too, an hour at most; then back to the admin. Logging out meanwhile ends both. Never as another admin, nor as a banned user. `ub.impersonated_by()` in SQL and `ub.impersonatedBy()` in Node say which admin, and the [audit log](../database/audit-log.md) has both. In `getSession()`, `session.impersonatedBy` is the admin's id: your app can show it |
| **Roles** | `setRole` writes the whole list. To give or take away one, `POST /api/admin/users/{id}/roles` ([below](#the-admin-api)): the others stay, those another admin gave meanwhile too. The same roles as `ub.grant_role` ([authentication.md](../auth/authentication.md#roles)) |
| **The last admin** | Stays one: their role can't be taken away, nor their account deleted (`LAST_ADMIN`). A banned admin doesn't count. In SQL, `ub.revoke_role` still does it |
| **List the users** | Sort by `email`: by `createdAt`, users imported together are on two pages, or on none. A list that can't be read is an error, `FAILED_TO_LIST_USERS`, where Better Auth answers an empty one |

- **At `/api/auth/admin/*`, only where the admin feature is:** a backend without `admin()` answers 404 there.
- **In external mode, the login server has the users:** ban them and set their passwords there. Their roles here are yours to give, with `/api/admin/users/{id}/roles`, unless `auth.external.roles-claim` takes them from the tokens.

### Accounts for your team

**Anyone may sign up, as a user; an admin makes the accounts of those who work on the app,** on another page and with another API. A signup never gives a role: one that asks for it is refused.

```ts
import { adminClient } from 'better-auth/client/plugins';
import { defaultRoles } from 'better-auth/plugins/admin/access';

// Your own roles, for the types. For Better Auth, an author is a user like any other.
const authClient = createAuthClient({
  ...client.authOptions,
  plugins: [adminClient({ roles: { ...defaultRoles, author: defaultRoles.user } })],
});

// Better Auth answers its errors, it doesn't throw them. No account made (the address has one): no email.
const made = await authClient.admin.createUser({ name, email, role: ['user', 'author'] });
if (made.error) throw new Error(made.error.message);
const sent = await authClient.requestPasswordReset({ email, redirectTo: '/reset-password' });
if (sent.error) throw new Error(`${name} has an account, but the email could not be sent`);
```

- **They choose their password,** with the link of the "Reset your password" email, which confirms their address too. The admin never knows it. The link lasts an hour; later, they ask for another one with "Forgot your password?".
- **The second call can fail after the account is made** (`auth.rate-limit.signup`, 5 a minute). They then ask for the email themselves.
- **Also when nobody may sign up:** an admin isn't asked [your rule](../auth/authentication.md#who-may-sign-up).
- **The first admin** is made in SQL, as [any admin](../auth/authentication.md#roles).

The page is `/team` in `projects/blog` (Angular) and `projects/blog-react`, for authors and admins.

## The tables

The rows of your own tables, only to read: everyone's, or those that one of your users sees.

**A right of its own:** the `read_tables` role, on top of `admin`. It opens every row of the project, so only SQL gives it:

```sql
SELECT ub.grant_role(id, 'read_tables') FROM ub.users WHERE email = 'me@example.com';
```

An admin can take it away, never give it, to themselves first. Without it, they can't set the password or the address of someone who has it either, which would let them log in as that user.

```ts
await client.get('/api/admin/tables');                                                    // their names
await client.get('/api/admin/tables/public.orders');                                      // everyone's rows
await client.get('/api/admin/tables/public.orders?as=ada@example.com');                   // those Ada sees
await client.get('/api/admin/tables/public.orders?as=visitor');                           // those of someone not logged in
```

- **As a user, it is their request:** the table's [policies](../database/database-structure.md#policies-your-choice-and-the-recommended-way) choose the rows, and a column that requests may not read isn't there. If they turned [two-factor](../auth/two-factor.md) on, as once they passed it. With the roles in the login server's tokens ([external mode](../auth/external-auth.md#roles)), as without a role: they aren't known here.
- **Everyone's rows** are read past the policies, by a SQL function that only the backend may call. A table with `FORCE ROW LEVEL SECURITY` holds back its owner too: a 409, see it as a user.
- **100 rows at a time,** the last of the primary key first: the newest, when the key counts up. For the next ones, pass the answer's `next` as `after`. A table without a primary key has its first 100 rows only.
- **Each value is text,** as PostgreSQL writes it: dates in UTC, a long text cut after 1000 characters, the size of binary data.
- **Never the framework's tables** (`ub`): they hold passwords and tokens. What an admin needs of them has its own routes.

## The admin API

Under `/api/admin/` (`framework/packages/admin/src/routes.ts`), JSON:

| Route | Answers |
|---|---|
| `GET overview` | The users (and the new ones of the last 7 days), the jobs and the emails by status, the files, the schedules, the framework's version, the last migrations |
| `GET jobs` | `{ jobs, older }`: by `status`, `kind` or all but a kind (`exclude`), with their last error, never what they were given (it may be large, or private). The emails are the jobs of kind `send_email` ([email.md](email.md)), with their recipient and subject in `email`; `to` searches an address |
| `POST jobs/{id}/retry` | Runs a failed job again, now, its attempts back to zero. 409 when another job with its unique key already waits |
| `POST jobs/retry` | The same for all the failed ones, chosen as in the list (`kind`, `exclude`, `to`): after a mail server's outage, `?kind=send_email`. Answers how many, `{ retried }` |
| `GET schedules` | The recurring jobs, their next and last run ([jobs.md](jobs.md)) |
| `GET files` | `{ files, older }`: name, type, size, owner, uploaded; `owner` searches an address |
| `GET tables`, `GET tables/{name}` | [Your tables](#the-tables), about how many rows each has, and `{ columns, rows, next }` for one. With the `read_tables` role too |
| `GET users` | In external mode, where Better Auth's routes are off: the newest 100, or a `search`, with their roles |
| `POST users/{id}/roles` | Gives or takes away one role, `{ role, granted }`, in every mode; answers those they have now. 403 to give `read_tables`; 409 for the last admin, and when the roles are in the login server's tokens |

- **The jobs and the files come 100 at a time, the newest first:** for the next ones, pass the answer's `older` as `before`, as it is. `null`: these are the last.
- **A slow query doesn't block the app:** it is stopped when the admin leaves the page, or after the backend's `function-timeout-seconds` (a 504).
- **What is Better Auth's isn't there:** banning, sessions, passwords ([above](#the-users)).
- **Reads the framework's tables directly,** with the application's account: no SQL of its own, but for [your tables](#the-tables).
- **In the OpenAPI document** (`framework/packages/openapi/spec/openapi.yaml`, tag `admin`): the admin's integration test checks each answer against it.

## Next steps

Built when they prove useful:

1. **Admin accounts apart from the app's users**, if the `admin` role proves too little: the builder of a game may
   not want to be one of its players. For now, the admin is a user of the project with the
   `admin` role, and each action is done as that user.
2. **Staff of an app** (support, moderators) get the project's own pages, built on its roles.
