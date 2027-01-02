# Unobase and Supabase

Both build an app on PostgreSQL, with users, files, realtime and functions already there. The difference is who holds the backend: **Supabase is a platform** your frontend talks to; **Unobase is a set of packages** inside a backend of yours.

> What this page says of Supabase was checked on its own site in December 2026 ([sources](#sources)). It changes fast: check there before you decide.

## In short

| | Supabase | Unobase |
|---|---|---|
| **What it is** | A platform: hosted, or its services in Docker on your server | npm packages in your Node app (Hono, Express, Fastify, NestJS) |
| **Maturity** | Used in production by many, with support plans | 0.x: things still change between versions, no support plans |
| **What the browser reaches** | Tables and functions, through a generated API; or only what you expose | Only your SQL functions and your endpoints, never a table |
| **What protects a user's rows** | Row-level security policies on each exposed table | The function's own `WHERE`; a simple policy as a second lock |
| **A function without a login** | Callable by `anon` unless you revoke it | Refused (401) unless it says `@public` |
| **Environments** | Separate [hosted projects](https://supabase.com/docs/guides/deployment/managing-environments) for staging and production, or a [persistent staging branch](https://supabase.com/docs/guides/deployment/branching) | [Named environments](configuration.md#environments) in one project share migrations and override settings by name. Production skips seed files. |
| **Code besides SQL** | Edge Functions (Deno) | Your backend (Node): any npm package, a debugger, long-running work |
| **To run it yourself** | About ten services; 4 GB of memory at least, 8 GB recommended | Your backend and a PostgreSQL |
| **Price** | Free plan; Pro from $25 a month | Free: you pay your server and your database |
| **Dashboard** | Studio: tables, SQL editor, logs, policies | [Routes](../features/admin.md) for admin pages of your own: users and roles, jobs, emails, files, the rows of your tables, also as one of your users. `projects/dashboard` has them, to copy, for each of your environments |
| **TypeScript types** | `supabase gen types` | [`unobase types`](../database/types.md): the same generator |
| **Clients** | JavaScript, Flutter, Swift, Kotlin, Python… | TypeScript; any other language over HTTP |

## How users' rows are protected

With Supabase's generated API, the browser writes the query, so **the table must defend itself**: a policy for each kind of access, on every table the API exposes. Without one, whoever may reach the table reads all of it. Supabase has made this safer: a table made in its dashboard has row-level security on, and it is changing its default so that a new table is no longer exposed until you grant it (announced from May 2026 for new projects, and from October 2026 for existing ones).

With Unobase, the browser can't write a query. It calls a function, and **the function says whose rows it answers**:

```sql
CREATE OR REPLACE FUNCTION fn.list_my_projects()
RETURNS SETOF public.projects
LANGUAGE sql
STABLE
AS $$
    SELECT * FROM public.projects WHERE owner_id = ub.user_id()
$$;
```

- **A login first:** without one, the call is refused before any SQL runs ([`@public`](backend.md#who-may-call-public) opens a function).
- **No complex policies:** the rules are in the functions, as ordinary SQL. One simple policy per table stays recommended, as a second lock.
- **It doesn't make mistakes impossible.** A function that forgets its `WHERE`, on a table without row-level security, answers everyone's rows. That is why we recommend the second lock, and why `unobase migrate` names the tables without row-level security and the [views that read past it](../database/database-structure.md#views), as Supabase's Security Advisor does ([whose rows](../auth/authentication.md#whose-rows)).

You can work this way with Supabase too: its tables in a schema the API doesn't expose, and only functions in the one it exposes. Unobase makes it the only way.

## Your own code

- **Supabase:** Edge Functions, on Deno. They accept npm packages and Node's built-in modules, though Deno's Node compatibility isn't complete.
- **Unobase:** your backend is a normal Node process. Write your routes in it from the start, or [rewrite a SQL function in Node](sql-to-node.md) when it grows.

Both use Docker on your machine for local development; Supabase has an experimental way without it.

## Authentication

Both have email and password, social login, passwordless login, passkeys (in beta at Supabase), two-factor, and can be the login server of other apps (OAuth 2.1 / OpenID Connect).

- **In Unobase:** your users in an existing [Keycloak](../auth/external-auth.md).
- **With one of [Better Auth's plugins](../auth/plugins.md)** in Unobase: organizations (teams whose members share data), codes by SMS, SAML single sign-on. At Supabase, codes by SMS are built in, SAML is on its paid plans, and you write the organizations' tables yourself.

## What it costs

- **Supabase hosted:** a free plan, whose projects pause after about a week of low activity; Pro from $25 a month, with $10 of compute included; restoring to any minute (point-in-time recovery) from about $100 a month more per project.
- **Supabase self-hosted:** free, on a server large enough for its services, which you update.
- **Unobase:** free. You pay a small Node server and a PostgreSQL, hosted or yours. Backups and updates are your database host's, or yours ([deploying](../deploy/README.md)).

## Choose Supabase when

- You want nothing to run: no server, no backend, with backups on the paid plans.
- You want to edit tables in a dashboard, or query them from the browser without writing a function.
- Your app is in Flutter, Swift or Kotlin and you want a ready client.
- You need SAML or SMS today, or a company behind the product.

## Choose Unobase when

- You have, or want, your own backend in Node, and the usual parts (login, files, jobs, email, realtime) in it.
- You want the browser to reach only what you wrote, with a login by default.
- You want one small server and any PostgreSQL, and no platform.

## Coming from Supabase

There is no migration tool. The ideas carry over, the names change:

| Supabase | Unobase |
|---|---|
| `supabase init`, `supabase start` | `unobase init`, `unobase up` ([CLI](cli.md)) |
| Supabase's MCP server | `unobase mcp`: the docs and your local database, only to read ([your AI assistant](cli.md#your-ai-assistant)) |
| `auth.uid()` | `ub.user_id()` |
| A policy `TO authenticated` | No `TO`, and `ub.is_authenticated()` in its condition: without it, `USING (true)` lets visitors read the rows too |
| A policy `TO anon` | No `TO`, and `ub.is_anonymous()` in its condition if it's only for visitors |
| `auth.users` | `ub.users`. [Bring your users](../auth/existing-users.md#from-supabase), with their passwords |
| `supabase.auth.signInAnonymously()` | `authClient.signIn.anonymous()`, with [the plugin](../auth/plugins.md#guests) |
| A policy on `realtime.messages` | `authorize`, of the channel, [in your backend's list](../features/realtime.md#channels) |
| A public Realtime channel | `public: true` there: [anyone listens](../features/realtime.md#public-channels), and `authorize` says who sends |
| A Before User Created hook | [`ub.may_sign_up(email)`](../auth/authentication.md#who-may-sign-up), a function of yours |
| `supabase.from('projects').select()` | a function, and `client.rpc('list_my_projects')` |
| `supabase.storage.from('docs').createSignedUrl(path, 3600)` | `ub.temporaryUrl(id, 3600)` in your backend, or `ub.temporary_url(id, 3600)` in a function ([temporary links](../features/storage.md#temporary-links)) |
| `supabase.rpc('name', args)` | `client.rpc('name', args)`; in your backend, `ub.db.fn.name(args)` |
| An Edge Function | A route in your backend |
| Tables in `public` | The same; the functions you expose are in `fn`, the only schema of the API |

Don't use Supabase's hosted database as Unobase's: its own API can serve the tables of `public` directly, past your functions ([hosted PostgreSQL](../deploy/hosted-postgres.md)).

## Sources

- Tables and the API: [tables no longer exposed automatically](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically), [securing your API](https://supabase.com/docs/guides/api/securing-your-api), [database functions](https://supabase.com/docs/guides/database/functions), [tables made in the dashboard](https://supabase.com/docs/guides/database/tables)
- Running it yourself: [self-hosting with Docker](https://supabase.com/docs/guides/self-hosting/docker)
- Edge Functions: [dependencies](https://supabase.com/docs/guides/functions/dependencies), [Deno's Node compatibility](https://docs.deno.com/runtime/reference/node_apis/), [local development](https://supabase.com/docs/guides/local-development)
- Authentication: [overview](https://supabase.com/auth), [passkeys](https://supabase.com/changelog/46458-passkeys-for-supabase-auth-beta), [two-factor](https://supabase.com/docs/guides/auth/auth-mfa/totp), [OAuth server](https://supabase.com/docs/guides/auth/oauth-server), [SAML](https://supabase.com/docs/guides/auth/enterprise-sso/auth-sso-saml), [SMS](https://supabase.com/docs/guides/auth/phone-login)
- Prices: [pricing](https://supabase.com/pricing), [point-in-time recovery](https://supabase.com/docs/guides/platform/manage-your-usage/point-in-time-recovery), [paused projects](https://supabase.com/docs/guides/platform/free-project-pausing)
