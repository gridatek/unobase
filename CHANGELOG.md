# Changelog

To upgrade a project, follow [these steps](docs/get-started/backend.md#upgrading).

## Unreleased

- The [React quick start](README.md#quick-start) and both React examples now use TanStack Start, TanStack Router and TanStack Query. The blog still renders on the server. The Better Auth UI example builds its static files in `dist/projects/react/frontend/client/`.

**Run `unobase migrate` before starting the updated backend.** The new [storage](docs/features/storage.md) migration adds logical buckets, temporary uploads and thumbnail paths. Existing `storage()` calls keep working. Install `sharp` in backends that enable image processing.

**[Your apps](docs/get-started/configuration.md#the-apps) are one list in `unobase.yaml`,** `apps`, each with a name and a type: a frontend, the backend, or one server for both. A dashboard is one more app: the backend allows its address, and `unobase frontend-config` writes its `config.json` with the others'. It takes the place of `frontend`, `backend`, `cors-origins` and `auth.external.other-client-ids`: write your apps there, then run `unobase backend-config` and `unobase frontend-config`. `unobase init` writes one app, one server for the pages and the API. The backend's own file, [`config.yaml`](docs/get-started/backend.md#its-settings-configyaml), has its settings at the top, without `apps` nor its name; in code, `settings: { port: '8080' }`.

- **[Your own emails](docs/features/email.md#custom-emails) have templates:** under a name of yours in `email.custom`, in each user's language, sent with `ub.sendTemplate` and `ub.sendTemplateToUser`, `ub.send_template` and `ub.send_template_to_user` in SQL. `{{ appUrl }}` is the address of the app that the email opens: the main one, or `app: dashboard`. Unobase's are in `email.built-in`, no longer in `email.templates`, and their names start with `ub-`: move your `verification`, `password-reset`… there, as `ub-verification`, `ub-password-reset`… Yours can't start with it. In SQL, the kinds of `ub.auth_email` are the same.
- **[Email templates and translations](docs/get-started/backend.md#its-emails-and-translations)** now use `config.yaml` and `translations/`. Run `unobase backend-config` to include the templates and HTML in the backend settings. Run `unobase build` to copy the translation files to each backend’s `config-dir`. The templates are the same in every environment: move an email of `unobase-<name>.yaml` to `unobase.yaml`, with a variable for what differs.
- **[A different email for each app](docs/features/email.md#a-different-email-for-each-app):** with a shop and its dashboard on one backend, the password reset, the login code and what else the dashboard's users ask for open it with their links, and can be other emails: write one in `email.custom`, with `overrides: ub-password-reset`, and give its name to the app, `apps.dashboard.emails.ub-password-reset: admin-password-reset`. `config.json` has the app's name: give it whole, `createClient(await loadConfig())`. A frontend's own client at the login server is `authClientId` there too, no longer `clientId`.
- Buckets can restrict uploads by role, type and size. Image buckets validate the bytes, apply orientation, strip metadata and save WebP images with an optional thumbnail.
- **A private file can be [read by others too](docs/features/storage.md#private-files-for-others-too):** the `authorize` of its bucket says who, at each download, such as a ticket's customer and the agents. Without it, still only the user who uploaded it. Private files are now sent with `X-Content-Type-Options: nosniff` and a sandbox, as public ones.
- Storage checks file availability for `HEAD` requests without opening a download stream. S3 uses `HeadObject`.
- Files served by the backend can be read in parts (`Range`): audio and video can go to any moment, and a download that was cut goes on. With their `ETag`, a file the browser still has isn't sent again. An app on another origin can do the same with `fetch`.
- **Links to private files that work without a login,** for a while: `ub.temporaryUrl(id, 3600)`, and `ub.temporary_url(id, 3600)` in SQL. For an invoice in an email, or a private photo in `<img src>` ([temporary links](docs/features/storage.md#temporary-links)).
- Public uploads and listings now include `url` and, when available, `thumbnailUrl`. Use `ub.public_url` and `ub.thumbnail_url` in SQL or `ub.publicUrl` and `ub.thumbnailUrl` in Node. Demo's `avatar_path` becomes `avatar_url`, and Shop's `image_path` and `image_paths` become `image_url` and `image_urls`.
- **[Bring the users you already have](docs/auth/existing-users.md), with their passwords.** Copy them in SQL, and give `auth({ verifyOldPassword })` the function that checks their hashes (bcrypt…). At a user's first login, the hash becomes Unobase's. With the commands for Supabase.
- **You say who may sign up:** `ub.may_sign_up(email)`, a SQL function of yours, for one company or by invitation. It is asked however the account is made ([who may sign up](docs/auth/authentication.md#who-may-sign-up)).
- `client.storage.list()` and `GET /api/storage/files` answer `{ files, older }` instead of an array: the newest 100 files, then the [older ones](docs/features/storage.md#listing) with `list({ before: older })`.
- A SQL function can say [how many calls](docs/get-started/backend.md#how-many-calls-rate-limit) a user or a visitor may make: `@rate-limit 5/minute` in its comment, or `await ub.rateLimitOrThrow('contact', 5, 'minute')` in a route. Past it: `429 too_many_requests`, with `retryAfter` in the client's error.
- **A login code no longer waits behind ten thousand notifications.** The accounts' emails go before the other jobs, as yours do with `urgent => true` (`{ urgent: true }` in Node). The other kinds of jobs take turns ([what goes first](docs/features/jobs.md#what-goes-first)). Taking a job with 100,000 waiting is about 14 times faster.
- In Node, use `ub.claimUpload`, `ub.publicPath` and `ub.thumbnailPath` with the same arguments as in SQL. The admin files API returns a null `ownerEmail` for application-owned files.
- [Push notifications](docs/features/push.md) to the users' browsers and phones: `ub.send_push(user_id, title, body, url)` in SQL, `ub.sendPush` in Node, `client.push.subscribe` in the app, and the new package `@unobase/push`. A device gets them as long as its session lasts.
- **A dashboard for a project and [its environments](docs/features/admin.md#one-dashboard-for-the-environments)**, to copy: `projects/dashboard`, which was `projects/angular`. Each environment serves its own, with its own login and admins; the sidebar opens the same page in another one, and the environment's name stays at the top, in red in production. The overview opens first, and says the version of Unobase and the last migration. Its example pages (notes, my files, sign up) are gone. Also for a project in external mode, `external = true` in `environments.ts`: it opens the company's login. `projects/shop` and `projects/helpdesk` have theirs, with one login for both.
- **[The rows of your tables](docs/features/admin.md#the-tables) in the dashboard,** only to read: everyone's, or as one of your users or a visitor sees them, to check your policies. `GET /api/admin/tables` needs the new `read_tables` role on top of `admin`, and only SQL gives it: `SELECT ub.grant_role(id, 'read_tables') …`.
- **[The dashboards of several projects](docs/features/admin.md#the-dashboards-of-several-projects) on one page, with one login:** `projects/meta-dashboard`, an example to copy. Each user sees the projects they were given, an admin of the page all of them.
- `@unobase/cli` no longer installs `oxfmt`, whose `tinypool` has critical advisories: `unobase types` formats with Prettier. Run it once after upgrading: a few lines of the file are laid out differently, so `unobase types --check` asks for it.
- **An upload goes on after a cut.** Over 8 MB, `client.storage.upload()` sends the file [in parts](docs/features/storage.md#large-files), and says how far it is with `onProgress`. The protocol is tus's: Uppy and the iOS and Android clients work too.
- `/api/docs` and `/api/openapi.json` also work in an app [built into one folder](docs/deploy/README.md#one-folder-the-pages-and-the-api-together), in dev mode: they answered 500, for files that such a build doesn't have.
- Demo downloads files through the authenticated client, including when the API runs on a separate origin.
- New command `unobase mcp`, for your AI assistant (Claude Code, Cursor…): it reads Unobase's docs, of the version you installed, and your local database, also as one of your users. It only reads, and none of Unobase's passwords, tokens and keys ([how](docs/get-started/cli.md#your-ai-assistant)).
- **New command `unobase pull --env production`:** your local database becomes [a copy of production's](docs/deploy/copy-production.md), without its personal data. `unobase.yaml` says what takes its place, in SQL, and production's server puts it there: the real values are never sent. No password, session or job comes along, and nothing changes if something fails.
- `admin()` also works in an app [built into one folder](docs/deploy/README.md#one-folder-the-pages-and-the-api-together): it read its version from a file that isn't there, and the server didn't start.
- In both blogs, an admin makes the accounts of the team at `/team`, authors and other admins, who choose their password from an email ([how](docs/features/admin.md#accounts-for-your-team)).
- Demo replaces an avatar in one database transaction. Shop supports ordered galleries owned by the application, including when the uploader leaves.
- **A call sent again after a cut does its work once:** `client.rpc('place_order', args, { key })`, or the `Idempotency-Key` header from any client. The [first answer is kept a day](docs/get-started/backend.md#a-call-sent-twice-idempotency-key) with what the call changed, and the next call with this key gets it. In a route of yours, `ub.db.once(args, work)`.
- Backends that use [OpenTelemetry](docs/deploy/opentelemetry.md) see their SQL functions and their jobs in it: how long each takes, which fail and why, how many jobs wait. Nothing to set in Unobase, and nothing changes without it.
- `unobase migrate` names the tables without [row-level security](docs/database/database-structure.md#policies-your-choice-and-the-recommended-way), where a function that forgets its `WHERE` answers everyone's rows. It is a warning: the migration goes on.
- `unobase migrate` also names the [views](docs/database/database-structure.md#views) that read past the policies of their tables, those without `security_invoker`: the table is protected, and the view still answers everyone's rows. `security_invoker = true` protects them, `false` says that they are for everyone.
- **[Audit log](docs/database/audit-log.md):** `SELECT ub.audit_changes('public.orders')` keeps who changed each row, when, and what it was before. Read it with `ub.row_history`, or `ub.rowHistory` in Node. The backend can't rewrite it. When an admin acts as a user, it has both, and `ub.impersonated_by()` gives the admin to your SQL.
- **Everything is in [UTC](docs/database/dates.md), and the app converts.** Unobase's connections and `unobase migrate` took the time zone of the server or of the machine: a date could be another day from one to the other. A date and time without its time zone (`2026-12-30T09:00`, a form's field) is now refused in a `timestamptz`, by the API and in Node: the app says it, [with `Temporal`](docs/database/dates.md#in-the-app), whose values `client.rpc` takes as they are and sends in UTC. A `timestamp` refuses one, which PostgreSQL would drop: it is for [9:00 on the clock](docs/database/dates.md#900-on-the-clock), with a `time_zone` column. `unobase migrate` names the `timestamp` columns without it.
- `unobase up` builds PostgreSQL's image with the old names of the time zones (`Asia/Calcutta`, `Europe/Kiev`), which Chrome and Node still give and `postgres:19` refuses. The first time takes some seconds more. A project's own image stays as it is. [Check your hosted database](docs/deploy/hosted-postgres.md#what-the-database-must-offer) if your tables keep a time zone.
- `unobase up` right after `unobase db-reset` no longer says "ports in use" on Windows: Docker Desktop has the ports a moment longer, and `up` waits for them, 3 seconds at most.
- **The authentication emails can be [in each user's language](docs/features/translations.md):** one template, and a file of texts per locale in `unobase/emails/translations/` (`{{ t.title }}`). Your app says the user's `locale`, at signup or with `updateUser`; `ub.user_locale()` and `ub.userLocale()` give it. `default-locale`, new in `unobase.yaml`, is for the users without one, and `config.json` has it (`defaultLocale`). `ub.auth_email` gets the locale in its `details`.
- [`ub.texts()`](docs/features/translations.md#pages-from-a-template-engine) in Node gives the texts of a page or an email from the same files, for a backend that writes its pages with a template engine, and for your own emails. The page also shows how to keep [content in several languages](docs/features/translations.md#content-a-blog-in-several-languages), such as a blog.
- **From a user's screen to the line in the log:** each request has a number, in the `X-Request-Id` header of its answer, in the log's line, and in `requestId` of an error whose cause is only in the log. In Node, `ub.requestId()` gives it for your own lines ([how](docs/get-started/backend.md#the-error-a-user-tells-you-about-requestid)).
- With GET, `client.rpc` also rejects an object, and what JSON writes as `null` (`NaN`, an invalid `Date`): the function got a text such as `[object Object]`.
- The jobs worker runs each standalone queue operation in one SQL statement, avoiding extra database round trips for storage settings.
- **A job has a [time limit](docs/features/jobs.md#time-limit).** One that never ended kept its place until the backend restarted. Add `timeout-seconds: 900` under `jobs:` in `unobase.yaml`, and give `job.signal` to what your handlers call.

## 0.16.0 (2026-12-29)

**A 0.15 database works as it is:** the framework's SQL did not change.

**RPC GET calls now reject `null`.** The [client](docs/get-started/client.md) rejects `null`, arrays containing `null` and `[""]` with a `TypeError` because GET would change their meaning. Use QUERY or POST if the function allows it. Pass `undefined` to omit an argument and use its SQL default. An empty array still works.

**The [quick start](README.md#quick-start) is one app:** its pages, rendered on the server, and its API are one Node.js server, and one folder to deploy. [Frontend and backend apart](docs/get-started/frontend-and-backend-apart.md) has the one of before.

### Fixes

- External login now works in WebKit on Windows even when the browser sends a session cookie. The login server ignores that cookie when exchanging the login code for a token.
- An app that logs in to realtime with a token, or sends a new one, while the database is away or slow connects again by itself. It was closed as not logged in, and stayed without realtime until the next login, or the next token in external mode.
- Realtime joins can retry after a failed presence lookup without losing saved messages or a pending `onResync`. A message received while joining no longer repeats after reconnecting.
- Leaving during a presence refresh no longer brings a member back. Quickly untracking and tracking again keeps the new state.
- Retrying all failed jobs skips jobs that another retry has already finished. A job handler can throw a value that cannot be converted to text without crashing the worker.
- With CORS enabled, private downloads keep `Cookie` and `Authorization` alongside `Origin` in the `Vary` header.
- Backends that share a feature list can shut down independently. Development servers keep RPC available until active requests finish. Test servers release the database even when stopping fails.
- OpenAPI describes anonymous RPC calls on backends without authentication. External clients now log out at token expiry even on an idle page when there is no refresh token.
- The CLI accepts mixed-case booleans and reports invalid values. `unobase new migration` counts versions such as `V7_2` and migrations in subfolders, and reports invalid versions without a stack trace.
- Nx detects `frontend.config-dir` in dotted and nested YAML, including environment blocks and files.

## 0.15.0 (2026-12-27)

**A database made with 0.14 or before can't be upgraded:** the tables of jobs and files changed. Create a new one: locally `unobase db-reset`, **which deletes its data**, then `unobase up`.

### Realtime: one `channel` object, one connection

`client.channel('room:42')` gives your app everything about a channel: what your backend and the others send, what it sends, and who is there ([guide](docs/features/realtime.md)). It was two connections and two APIs, one for what is saved and one for what isn't.

```ts
const channel = client.channel('room:42');
channel.on('moved', ({ x, y }: Moved) => move(x, y));
board.onclick = ({ x, y }) => channel.send('move', { x, y });
channel.members; // who is here
```

- **`ub.publish` and `ub.broadcast` arrive in the same `channel.on`.** Only your backend chooses what is kept for who is away.
- **After a lost connection,** the app is back in its channels, and gets what was saved meanwhile. `channel.onJoined` says when, to load its data.
- **`channel.onMembers`** says who came and who left, with their last state, and `me` which one is this app.

**New: the changes of a table go to a channel,** without a trigger to write ([guide](docs/features/realtime.md#following-a-table)). One line in a migration:

```sql
SELECT ub.publish_changes('public.moves', 'room:{room_id}', columns => ARRAY['id', 'x', 'y']);
```

The app gets them with `channel.on('moves', ({ change, row }: TableChange<Move>) => …)`.

**New: guests.** Someone plays without an account, with Better Auth's `anonymous` plugin, and keeps their place when they sign up ([guide](docs/auth/plugins.md#guests)).

**New: your channels are a list in your backend,** each with its rules in one place, and a channel that isn't in it is closed ([guide](docs/features/realtime.md#channels)). They were in SQL functions, `ub.realtime_authorize` and `ub.realtime_presence_state`, which are no longer asked.

```ts
realtime([
  {
    name: 'room:*',
    authorize: async (channel, ub) => …, // who may join, and send
    onMessage: async (channel, event, payload, ub) => …, // what the app sends: check it, then ub.broadcast
    presenceState: (channel, state, ub) => …, // what a member shows the others
  },
]);
```

**New: public channels.** Anyone may listen, with nobody logged in: a live score, a game people watch ([guide](docs/features/realtime.md#public-channels)). `authorize` says who may send there.

```ts
realtime([{ name: 'scores', public: true }]);
```

**New: a game to read** (`projects/game`), in plain TypeScript: guests play, anyone watches, and the backend checks each move.

**New: a blog to read,** in Angular (`projects/blog`) and in React (`projects/blog-react`), rendered on the server (SSR), who is logged in included, with accounts and posts to write: its pages and its API are one Node.js app, and [one folder to deploy](docs/deploy/README.md#one-folder-the-pages-and-the-api-together).

**What changes for a project:**

| Before | Now |
|---|---|
| `client.realtime.on('user', 'order', ({ payload }) => …)` | `client.channel('user').on('order', (payload) => …)` |
| `client.realtime.channel('room:42')` | `client.channel('room:42')` |
| `channel.on('typing', ({ payload, from }) => …)` | `channel.on('typing', (payload, { from }) => …)` |
| `channel.broadcast(…)` | `channel.send(…)` |
| `channel.presence`, `channel.onPresence(…)` | `channel.members`, `channel.onMembers(…)` |
| `client.realtime.connectionId` | `member.me` |
| `client.realtime.onError`, `client.realtime.onResync` | `channel.onError`, `channel.onResync` |

- **`ub.realtime_authorize` and `ub.realtime_presence_state` move to Node:** each channel's `authorize` and `presenceState`. Then [drop the two functions](docs/database/database-structure.md#removing-a-function). A channel that isn't in your list yet is closed.
- **`GET /api/realtime/events` is gone,** with its stream: everything goes through `GET /api/realtime/socket`. On a host or a network that blocks WebSockets, there is no realtime.
- **Without `@unobase/client`:** on the socket, `broadcast` is `send` from the app and `message` from the backend; `join` takes a `position` ([the messages](docs/features/realtime.md#the-socket)). Their schemas are `RealtimeClientMessage`, `RealtimeServerMessage` and `RealtimeErrorCode`.
- **In Node, `ub.live` is gone:** `ub.realtime`.

**Fixed:**

- A guest who left with `authClient.deleteAnonymousUser()` was still logged in for `@unobase/client`.
- An `authorize` that failed stopped the 30-second check of the connection's other channels: someone no longer allowed stayed in them.
- After another user logged in on the same app, the others saw them with the state (`track`) of the user before. A login or a logout forgets it now: call `track` in `channel.onJoined`.
- An app that came back with many channels could be left out of some of them: joining counted in the limit of 30 messages a second, and what was over it was lost.
- A phone or a computer asleep held up the backend's stop for up to 30 seconds.
- A slow database made connections close: their pings waited behind it.
- A channel the backend failed to open is asked again after 5 seconds. It never was.
- A database restored to an earlier moment while the backend runs: apps in their channels missed what was saved before the backend was listening to it again (up to 20 seconds).

### `ub` in Node: the names of SQL, in every framework

`mountUnobase` gives you one object, `ub`, which knows who is calling and has the functions of SQL's `ub`: `ub.send_email(…)` in SQL is `ub.sendEmail(…)` in Node, with the same arguments ([guide](docs/get-started/backend.md#ub-in-node)).

- **New:** `sendEmail`, `sendEmailToUser`, `enqueueJob`, `publish`, `notifyUser`, `scheduleJob`, `unscheduleJob`, `grantRole`, `revokeRole`. Inside `ub.db.transaction`, they are kept with the change, or not at all. They were SQL to write in a string.
- **New: `ub.db.fn`, your SQL functions from Node, with their types:** `await ub.db.fn.create_project({ project_name: 'Website' })`, without HTTP. Give it the types `unobase types` writes in one declaration, the same in every framework ([guide](docs/get-started/backend.md#your-sql-functions-ubdbfn)).
- **New: your backend in the channels.** `ub.broadcast('room:42', 'moved', { x: 1 })`, in SQL too, sends to everyone in the channel now, without saving it. `onMessage` gets what the app sends, checks it, and decides what the room receives ([guide](docs/features/realtime.md#checking-what-the-app-sends-onmessage)).
- **New: `ub.recheckChannel('room:42', userId)`,** in SQL too: someone you removed from a channel is out at once, not within 30 seconds.
- **`from` may be null** in a channel's message: the backend sent it.
- **Fixed: `ub.has_role_or_throw` in the rule of a channel refuses it.** It was an error in the log, and someone who lost the role stayed in the channels they had joined.

**What changes for a project:**

- **`c.var.unobase`, `req.unobase` and `request.unobase` are `ub`,** the one `mountUnobase` returns: `ub.db.transaction(…)`, `ub.isAuthenticated()`, `ub.hasRole('admin')`. In Fastify, `app.unobase` is `app.ub`. `twoFactorPassed` is `ub.twoFactor()`.
- **`OrThrow` in a name means it stops the request,** in SQL too. They only answer without it:

  | Before | Now |
  |---|---|
  | `user` | `ub.getCurrentUser()`, null for a visitor |
  | `requireUser()` | `ub.getCurrentUserOrThrow()`, or a 401 |
  | `requireRole('admin')` | `ub.hasRoleOrThrow('admin')`, or a 401 or 403. It returns nothing: for the user too, `ub.getCurrentUserOrThrow()` |
  | `PERFORM ub.require_role('admin')` in SQL | `PERFORM ub.has_role_or_throw('admin')` |

  Rename it in your SQL files. A database that already exists keeps the old function, and `unobase migrate` names it: reset your local one, or drop it with `DROP FUNCTION IF EXISTS ub.require_role(text)` in a migration.
- **NestJS: inject `Unobase`,** `constructor(private readonly ub: Unobase) {}`, in place of `UnobaseDb` and `@Inject(UNOBASE)`. It is a singleton: your services no longer have to be made again for each request.
- **In a job handler, `job.db(work)` is `ub.db.transaction(work)`,** with `ub` the second argument: `async (job, ub) => …`.
- **The types `RequestDb` and `UnobaseRequestContext` are gone:** a service takes `ub: Unobase`.

### Your own routes: no `openapi.yaml` anymore

Your routes are your framework's: you no longer describe them a second time in a YAML file. Unobase doesn't read it, check their calls with it, or write types from it. `/api/docs` still shows the SQL functions and the framework's routes in dev mode, with nothing to write.

**What changes for a project:**

- **Delete `openapi.yaml`,** the `defaults: { 'openapi.file': … }` of `mountUnobase` (the option `defaults` is gone: `settings` stays), and `endpoints` and `spec` under `types` in `unobase.yaml`. Until then, the backend and the commands stop and name them. `ajv-formats` can be uninstalled.
- **Check what your routes receive:** the file did it, nothing does now. With zod, a JSON schema in Fastify, a `ValidationPipe` in NestJS ([backend.md](docs/get-started/backend.md#custom-endpoints)).
- **`createClient<Database>()`** has one type. For a route of yours, give the call its answer's: `client.get<ProjectStats>('/api/project-stats')` ([client.md](docs/get-started/client.md#your-own-routes)).
- **`/api/rpc` is only for the SQL functions:** a route of yours at `/api/rpc/<name>` no longer takes the place of the function, it stops the backend at startup. Give it an address of its own and call it with `client.post<…>('/api/projects', …)`: the guide [Rewrite a SQL function in Node](docs/get-started/sql-to-node.md) shows it in Hono, Express, Fastify and NestJS.
- **A route on another address the framework answers** (`/api/health`) stops the startup too: it never ran.
- **The size of a body** sent to your routes is limited by your framework only: `x-max-body-size-kb` and `backend.max-body-size-kb` no longer count there. Hono has no limit unless you add its `bodyLimit`.

### The types: written by Supabase's generator

`unobase types` now runs [Supabase's generator](docs/database/types.md) on your database, instead of one of our own: `Database`, `Tables<'projects'>`, `Enums<'…'>`, as in a Supabase project.

**What changes for a project:** run `npx unobase types`, then follow your type check.

- **`createClient<Database>()`,** without `values`. In `unobase.yaml`, take `name` and `names` out of `types`; the command has no `--name` anymore.
- **`ProjectRow` is `Tables<'projects'>`,** for a view too; a composite type is `CompositeTypes<'…'>`.
- **Dates are texts, in the frontend and the backend,** the same as in the API's JSON (`2026-12-18T14:32:40.038123+00:00`): `new Date(project.created_at)`. They were Temporal values. No polyfill is needed.
- **`numeric` is a number.** It was a text in the backend's queries.
- **A composite type's fields may all be null.** Let your functions answer a table or a view instead: the generator knows which columns of a view are never null.
- **The hint `@not-null` is `@notNull`,** as Supabase writes it.
- **An argument doesn't take `null`:** give it `DEFAULT NULL`, and leave it out of the call.
- **A row or none:** `RETURNS SETOF`, an array that may be empty. In dev mode, the backend's log names a function that answers `null` where its types say it doesn't.
- **`/api/openapi.json`** says a function's result as its types do, without a `null` for each.

### SQL functions: the types and the API say the same

([guide](docs/get-started/backend.md#what-is-exposed))

**What changes for a project:**

- **`RETURNS TABLE` of one column answers rows,** `[{ score: 1 }]`, as its types say and as Supabase does. It answered the values, `[1]`: for those, write `RETURNS SETOF integer`.
- **The columns of `RETURNS TABLE` are `| null`,** as the guide said and the types didn't: `result[0].price.toFixed()` was accepted, and failed on a null. Name those that never are: `@notNull price` in [the function's comment](docs/database/types.md#what-may-be-null).
- **`unobase types` writes only the functions the API has,** and names the others, with why. TypeScript accepted calls that got a 404: overloaded names, arguments without a name, a `@method` the function can't answer.

**Fixed:**

- `RETURNS SETOF … ROWS 1` was typed as one row. It is a list, as in the answer.
- In dev mode, `ub.db.fn` in a transaction waited for a second connection: 10 seconds, then an error, when there was none left.
- A `jsonb[]` in a composite type takes any JSON, as an argument `jsonb[]` does. Lists in it were refused.
- A result's column named `the row` hid the others.
- `/api/openapi.json` lists the error codes an answer may have, instead of any lowercase word.

### Your SQL: `${…}` is text

`unobase migrate` stopped at a `${name}` in a migration, a function or a seed ("No value provided for placeholder"), and wrote the app account's password in place of `${app_password}`. What you write is now what the database gets: an email's text, a JavaScript template ([migrations.md](docs/database/migrations.md#flyway-configuration)).

### Logging in: what Better Auth does is left to it

**Fixed:**

- **`rememberMe: false` lasted one call:** the next one to the backend made it a session of 30 days, kept when the browser closed. It is gone with the browser again, and after a day ([authentication.md](docs/auth/authentication.md#endpoints-and-sessions)).
- On a login server, the `session.token` a page's scripts can read got a 401 from `/api/auth/oauth2/delete-consent`, but the app's refresh tokens stopped working. It changes nothing now.
- An API key of a user whose role requires two-factor is refused by Better Auth's own endpoints too ([plugins.md](docs/auth/plugins.md#api-keys)).
- The login server's discovery document includes Better Auth's caching headers and appears in `/api/openapi.json` when the login server is enabled.

### `@unobase/client`: whose call it is, and why a login failed

**Fixed:**

- **A call could be sent as another user** (external mode): refused with a 401, or waiting for a new token, while someone else logged in in another tab of the app. It fails with the 401, or goes out as the user who made it ([external-auth.md](docs/auth/external-auth.md#the-client)).
- In the same moment, a refresh for the user before logged the new one out, in every tab.
- **Another user logs in in another tab** (external mode): the app wasn't told, and still showed the one before, while its calls were the new user's. `client.onLoggedOut` is called.
- **In cookie mode, the channels stayed the user's before** when another tab logged out, or in as someone else: what the app sent there was still theirs. They follow the session as soon as Better Auth's client has read it, and `client.onLoggedOut` is called.
- **`client.external.loginError()` was `null` when the login server refused the login** on the way back, or didn't answer: it says why. Whoever was logged in before still is.
- **A call made in the app's own `onSuccess`** of Better Auth's client (`signIn.email({ … }, { onSuccess })`) got a 401 in token mode: this client didn't know of the login yet.
- In token mode, an answer to `getSession()` that arrived after a logout could give the token back.
- Cancelled while an error's answer arrives, a call fails with an `AbortError`, not `http_error`.

**Changed:**

- **`createClient({ auth: 'external' })` has `external` in its types:** `client.external.login()`, without `!` or `?`.
- **A `token` in cookie mode is an error:** it was never sent. In a browser: `createClient({ auth: 'token', token })`.
- `authConfig()` takes a `signal`, as the other calls.
- The types show only what is for your app: `client.realtime` has `connected` and `close()`.
- **Breaking: `new UnobaseClient()` is gone.** A client comes from `createClient()`, with the same options; `UnobaseClient` is its type.

### Under load: who waits, what they are told, and what the log says

([guide](docs/deploy/README.md#under-load), with how many connections to plan)

**What changes for a project:**

- **A call waits 10 seconds at most for a connection to the database,** then answers a 503 `unavailable`. It waited as long as the slow calls before it: 47 seconds for one, in our test.
- **Without a database, calls answer a 503 `unavailable`,** not a 500, Better Auth's endpoints included. The backend connects again within about 2 seconds.
- **`/api/health` stays `UP` when the backend is only busy.** Ten slow calls made it `DOWN`, and a host may restart the backend for that. It has its own connection: one more for each backend.
- **The log's lines are new,** if you search them: `Unobase: POST /api/rpc/buy failed: …`, a few lines with the cause, instead of `Unobase: request failed` and forty.

**Fixed:**

- People logging in no longer slow everyone else: with 20 at once, the others' calls went from 440 to 23 a second.
- A database that refuses connections, or has none left, is said once a minute. It wasn't said at all, or in 23 lines a second.
- A call that holds a connection for more than 2 seconds is named in the log.
- One trip less to the database for each call of a logged-in user.
- The sockets' sessions are checked one round at a time, however many there are.

### Storage: a file and its content, both or neither

([guide](docs/features/storage.md#uploading))

**What changes for a project:**

- **`storage.s3.public-bucket` must be another bucket than `storage.s3.bucket`:** the same one is refused at startup. Private files could be read by anyone.
- **Moving to another storage has [new steps](docs/features/storage.md#moving-to-another-storage):** the backend stops for the end of the copy, so that a file deleted meanwhile doesn't stay in the new one. Each file says where its content is (`ub.files.store`), and a few lines of SQL say that you moved them. `ub.deleted_files` has `store` in place of `public`.

**Fixed:**

- An upload whose database answer was lost left a file without its content.
- An upload that failed while the storage failed too, or the backend was killed, left its content for good: readable by anyone when it was public. It goes within the hour.
- A storage slow to delete held a connection of the pool, and the calls waited.
- After a change of bucket, what was still to remove from the first was forgotten, and stayed there. It is kept, and the log says so.
- `storage.s3.create-bucket`: a public bucket made without its policy, because of a failure in between, answered 403 to browsers for good. It gets the policy at the next upload.
- A file uploaded with a content type that isn't one was listed with it, and downloaded as `application/octet-stream`. It is `application/octet-stream` in both.

### Jobs: one instance at a time

([guide](docs/features/jobs.md))

**What changes for a project:**

- **A job's kind has at most 59 characters.** PostgreSQL cuts a function's name at 63: a longer kind could run the SQL handler of another one.
- **One more connection for each backend,** to keep the running jobs its own: 2 × `db.pool-size` + 3 ([how many to plan](docs/deploy/README.md#under-load)).
- **A schedule's kind and payload** (64 KB) are checked when it is declared, as a job's.

**Fixed:**

- A failed job run again could be marked done by its former attempt, still running on another instance.
- When the handlers or the requests held every connection of the pool, a running job lost its lease, and another instance ran it too.
- One locked job, its lease ended, held up all the others.
- A schedule could add a run while the one before was starting.
- A cron that comes less than every 5 years was refused, or stopped every schedule: a February 29 on a Sunday.

### The admin: many rows, and mistakes that are said

**What changes for your admin pages:**

- **`GET /api/admin/jobs` and `/api/admin/files` answer `{ jobs, older }` and `{ files, older }`,** 100 at a time: pass `older` as `before` for the next ones. `to` searches the emails of an address, `owner` the files of one.
- **A job comes without its `payload`,** which may be large, or private. An email's recipient and subject are in `email`.
- **`POST /api/admin/jobs/retry`** runs all the failed jobs, or emails, again.
- **`POST /api/admin/users/{id}/roles`** answers the user's roles, `{ roles }`, not a 204. When they come from the login server's tokens, it is refused (409): it did nothing.
- **The last admin stays one:** taking the role away or deleting the account is refused, from the app. SQL still does it.
- **Sort the users by `email`,** not `createdAt`: users imported together were on two pages, or on none.

**Fixed:**

- The admin's queries stop when the page is left, or after `backend.function-timeout-seconds`: a dozen that waited blocked the whole app.
- A list of users that can't be read is an error. It said that there are none.
- Banning someone logged in more than 100 times closes all their open pages at once.
- Logging out while acting as a user ends the admin's own session too.
- Acting as a banned user, and running again a job whose unique key already waits, say why they are refused.
- `projects/angular`: a refusal or a lost connection is always shown, a session that ended leads to the login, one's own admin role is asked first, and a user's panel stays open while the list moves.
- `projects/angular`: logging out without a connection says so, and you stay logged in. It showed the login while the session was still open: a reload was enough to be back in. The same for going back to one's account after acting as a user.
- `projects/angular`: passkeys, devices and login providers that can't be read are an error. The settings said "No passkey yet", showed no device, and offered to link again a provider already linked; the login page said nothing.
- `projects/angular`: the overview's "Failed jobs" and "Emails not sent" open the failed ones. The status chosen is in the page's address (`/admin/jobs?status=failed`), so a reload keeps it.

`ub.db.asSystem(work, { timeoutSeconds, signal })`: the same limits for your own privileged queries.

### Your own routes: Hono, Express, Fastify and NestJS

**What changes for a project:**

- **`db.transaction` runs as whoever is calling, visitors included,** in a route of `publicRoutes`: `ub.user_id()` is then `NULL`. It answered a 401. Routes that aren't listed still need a login.
- **A query of `db.transaction` runs `backend.function-timeout-seconds` at most** (30 in a new project), then a 504. A `GET` whose caller leaves is stopped; a change goes on to its end. For a longer one: `SET LOCAL statement_timeout = '5min'` in the transaction.
- **A transaction inside another is part of it:** services that call each other are kept or undone together. `ub.db.asSystem` inside one is now an error: run it before or after. Both could block the backend for good once every connection waited.
- **Express: `express.json()` before `mountUnobase` stops the startup,** with the line to move. Functions lost their arguments, silently.

**Fixed:**

- Hono: a route that makes its own `Response` keeps the CORS headers, and your own `cors()` no longer doubles them. `mountUnobase` takes a `Hono<Env>`. A body that isn't JSON is a 400, not a 500. `basicAuth` makes the browser ask for the password.
- Express: `publicRoutes` knows the paths of an `express.Router`. Realtime's events arrive with `compression()`. A missing file's answer no longer has its path on the server.
- NestJS: your own filter for every error gets Unobase's with their status (401, 409…), not as a 500.
- Fastify: errors go to the app's logger.
- An error with a 5xx status, a 503 for example, keeps it.
- Said instead of silent: `ub.start()` forgotten.
- Odd requests of scanners (`TRACE`, a wrong `Host`) get a 4xx and no longer fill the log as bugs.

### Deploying: the guides work word for word, and mistakes are said

CI now deploys the README's project as [the guides](docs/deploy/README.md) say: the migration, the backend's image, the frontend, a backup and its restore.

**What changes for a project:**

- **The backend no longer needs the owner's password:** `backend-config` leaves `db.migration-user` and `db.migration-password` out. `unobase config --env production` lists the variables of the backend and of the migration apart; in its JSON, each says which with `for`.
- **A deployment without a mail server sends no email**, and its log no longer has their text, with links and codes that log in. Each email becomes a failed job.
- **Stop your backend on `SIGTERM`**, as [the new lines of the README's backend](docs/get-started/backend.md#stopping) do: without them, a container is killed with its requests in progress.

**Said instead of silent:**

- Behind a proxy without `backend.client-address-header`, all visitors share one login limit: the backend warns.
- A deployment still with `example.com` addresses is refused, each one named.
- `unobase migrate` says in a line that the server doesn't answer, refuses the account, or has a certificate this machine doesn't know. It warns when PostgreSQL isn't version 19.
- A storage folder the backend can't write in stops it at startup, not at the first upload.
- `GET /api/health` answers within 3 seconds when the database is frozen.

**Certificates:** `unobase init` writes `db.ssl: verify-full`. The migration trusts the same authorities as the backend, Node's, with `NODE_EXTRA_CA_CERTS` for [a provider that has its own](docs/deploy/hosted-postgres.md#a-provider-with-its-own-certificate-authority).

### The generated types and `@unobase/client`

**What changes for a project:**

- **The token for `Authorization: Bearer` is the login's `set-auth-token` header only.** Unobase's client reads it for you. The one in the JSON answers (`session.token` of `get-session`, `list-sessions`, a login) is refused: any script in the page could read it, and use the session without the cookie. A mobile app that logs in with a provider exchanges its code [as the guide now says](docs/auth/social-login.md#without-cookies-a-mobile-app).
- **A web worker uses the page's cookie,** as the page does.
- **`loadConfig()` reads `/config.json`** from any page of the app: opened on `/notes/1`, it read `/notes/config.json` and took the defaults. An app in a folder without `<base>` gives its address: `loadConfig('/shop/config.json')`.

**New:**

- **`signal` on every call** cancels it: `client.rpc('search', { query }, { signal })` ([client.md](docs/get-started/client.md#cancelling-a-call-signal)).
- **`client.onLoggedOut` in cookie mode too:** the user's session ended on another device, or expired.
- **`client.token = …`** opens and closes realtime, as a login and a logout do.

**Fixed:**

- A page answered instead of the API's JSON is a `UnobaseError` with the code `not_json`, which names the call and what to check.
- `unobase types` says in a line why it can't: no stack trace.

## 0.14.0 (2026-12-25)

### Breaking: Better Auth's own endpoints

The accounts and logins are Better Auth's, as they are: its endpoints under `/api/auth`, its own default address, its client, its documentation, and the pages made for it ([Better Auth UI](https://github.com/better-auth-ui/better-auth-ui), in the new React example). Unobase's own endpoints and `client.auth` are gone. How to call them: [client.md](docs/get-started/client.md#logging-in-better-auths-client).

```ts
const client = createClient({ backendUrl });
const authClient = createAuthClient(client.authOptions); // from better-auth/client, or /react, /vue…
```

| Before | Now |
| --- | --- |
| `client.auth.signup(email, password)` | `authClient.signUp.email({ email, password, name })` |
| `client.auth.login(email, password)` | `authClient.signIn.email({ email, password })` |
| `client.auth.me()` | `authClient.getSession()`: `{ user, session }`, the roles in `user.roles` |
| `client.auth.logout()` | `authClient.signOut()` |
| `client.auth.providers()` | `client.authConfig()` |
| `client.auth.onLoggedOut(…)` | `client.onLoggedOut(…)` |
| `client.auth.login()`, `logout()`, `me()`, `loginError()` in external mode | `client.external.login()`, `logout()`, `user()`, `loginError()` |
| Passkeys, two-factor, codes by email, the consent page | Better Auth's plugins: [passwordless.md](docs/auth/passwordless.md), [two-factor.md](docs/auth/two-factor.md), [login-server.md](docs/auth/login-server.md) |

- **`/auth` is now `/api/auth`**, as [every path of the backend](#breaking-everything-is-under-api). What you give others changes with it: each login provider's return address (`/api/auth/callback/<provider>`), `auth.external.issuer` when it is a Unobase login server (`https://login.example.com/api/auth`), and an app's back-channel logout address.
- **Errors under `/api/auth`** are Better Auth's: `{ code, message }`, the code in capitals (`INVALID_EMAIL_OR_PASSWORD`).
- **The links in emails** open the backend, which goes on to your page: `/verify-email` is no longer needed, `/reset-password?token=…` stays.
- **The `email-changed` email** is gone: the old address is asked first instead.
- **`/api/auth/*` refuses other sites' pages:** a frontend on another origin must be in `cors-origins`, as for the rest of the API.

### Breaking: everything is under `/api`

A proxy now has one path to forward to the backend, `/api`, and your frontend's pages can have any other address. With Unobase's client, your calls don't change.

| Before | Now |
| --- | --- |
| `/rpc/<name>` | `/api/rpc/<name>` |
| `/storage/…` | `/api/storage/…` |
| `/realtime/…` | `/api/realtime/…` |
| `/actuator/health` | `/api/health` |
| `/admin/api/…` | `/api/admin/…` |
| `/openapi.json`, `/docs` (dev mode) | `/api/openapi.json`, `/api/docs` |

- **To change in your project:** your proxies, your host's health check, and the `/rpc/<name>` paths written in your code: `publicRoutes`, `openapi.yaml`, the routes that replace a SQL function. Then run `unobase types`.
- **Your own routes stay where they are.** They can be under `/api` too, but for the names above, `/api/auth` and `/api/admin`.

### Breaking: the auth tables are Better Auth's

What its generator makes ([better-auth.md](docs/auth/better-auth.md#database)), with the names you know: `ub.users`, `ub.sessions`, `ub.oauth_clients`…, `user_id`, `email_verified`. Your plugins' tables too: `ub.organizations`, `ub.members`. In your SQL that adds a user, `name` and `email_verified` have no default anymore, nor has `updated_at` in `ub.accounts` and `ub.sessions`: give them. `two_factor_enabled` can be null, for a user who never turned it on.

### Breaking: the roles are Better Auth's

A user's roles are in `ub.users.role` (`admin,user`), the field of Better Auth's admin plugin, where a new user has the role `user`. `ub.user_roles` is gone. `ub.has_role`, `ub.roles`, `ub.require_role`, `ub.grant_role(id, 'admin')`, `ub.revoke_role` and `roles` in the session are the same. A role for a user who isn't there is now an error, as is a name that is no role's in `ub.revoke_role`.

**A login server no longer gives roles in its apps:** each app gives its own, in its own `ub.users.role` ([login-server.md](docs/auth/login-server.md#roles)). The third argument of `ub.grant_role` and `ub.revoke_role` and `app` in `ub.register_client` are gone, and so are the roles in its tokens: remove `auth.external.roles-claim` from the apps that log in there, then give the roles in each app. With another login server (Keycloak), `roles-claim` works as before.

### Breaking: the email hook's third argument

`ub.auth_email(kind text, link text, details jsonb)` ([authentication.md](docs/auth/authentication.md#email-texts)): the third argument was the login code, it is now everything the templates have. Write `details ->> 'code'` instead of `code`. `unobase migrate` warns about the old form.

### Breaking: a SQL function has a time limit

A slow function held its connection to the database until it ended, even after its caller had left: ten of them, and the backend answered nobody. A call to `/api/rpc` now has a limit ([backend.md](docs/get-started/backend.md#how-long-a-function-may-run)): past it, `504 timeout`, and nothing is changed. When the caller leaves, the function is stopped too.

- **To add to `unobase.yaml`,** under `backend`: `function-timeout-seconds: 30`, or the time you want, up to an hour.
- **Longer work** is a background job.

### Breaking: no admin page, only its routes

Unobase has no page of its own any more: an admin is part of your app, in your framework and your design. `admin()` gives your backend the routes ([admin.md](docs/features/admin.md)), and `projects/angular` has every page of the old admin, to copy.

- **Gone:** the page at `/admin` (the address is yours now), `@unobase/admin-backend`, `unobase admin`, `backend-config --admin` and `frontend-config --admin`, the Nx targets `admin`, `admin-backend-config` and `admin-frontend-config`.
- **To remove from `unobase.yaml` and `unobase-local.yaml`:** `admin-frontend` and `admin-backend`, unknown settings now.
- **`admin()` takes no options:** it was `admin({ page: false })` for the routes alone.
- **`/api/admin` asks for a user with the `admin` role in dev mode too.** It was open to your own machine, for the page.

### Added

- **An Angular example, `projects/angular`,** with pages of its own to copy: the login with two-factor and passkeys, the settings of the account, and the admin's users, jobs, emails and files, on [the admin's endpoints](docs/features/admin.md#the-admin-api) and made with [semantic components](https://www.semantic-components.com).
- **What an admin does with the users** ([admin.md](docs/features/admin.md#the-users)), with Better Auth's `adminClient()`: ban, for a time or not; end their sessions; create, delete; set a password; give roles; act as a user, an hour at most.
- **Better Auth's plugins:** `auth({ plugins: [organization()] })` ([plugins.md](docs/auth/plugins.md)). Their tables are made by your migrations, with the SQL the backend gives you; their endpoints are under `/api/auth`, for Better Auth's own client. An [API key](docs/auth/plugins.md#api-keys) of its plugin is its user in your SQL functions and routes too.
- **The user's account** ([account.md](docs/auth/account.md)): change password, email, name and picture, where they are logged in, delete account.
- **A React example** (`projects/react`), with Better Auth UI's login, settings, organization and admin pages, and usernames.
- **Every login provider of Better Auth**, 36 instead of 5 ([social-login.md](docs/auth/social-login.md#providers)).
- **10 wrong passwords in a row lock the account's login by password for 15 minutes**, from any address, with the `username` and `phoneNumber` plugins too ([authentication.md](docs/auth/authentication.md#endpoints-and-sessions)): `429 ACCOUNT_TEMPORARILY_LOCKED`. The limits per address let an attacker with many addresses try without end.
- **A function that doesn't keep its types is said in dev mode** ([openapi.md](docs/database/openapi.md#hints)): the backend's log names the function and the field, when a `@not-null` one is null or a `jsonb` isn't its `@schema`.
- **The API's documentation** (`/api/docs`, in dev mode) shows only the endpoints of the features your backend has, and all of Better Auth's, your plugins' included ([openapi.md](docs/database/openapi.md#served-in-dev-mode-only)).
- **An email tells the user that a login provider was linked** to their account ([social-login.md](docs/auth/social-login.md#linking-accounts)): the kind `provider_linked` of the email hook, the template `provider-linked`.
- **On a phone** ([social-login.md](docs/auth/social-login.md#without-cookies-a-mobile-app)): linking a provider without cookies, and Apple's own dialog in an iPhone app (`auth.providers.apple.bundle-id`).
- **5 emails of a kind an hour to an address** ([authentication.md](docs/auth/authentication.md#email-verification-and-password-reset)), with `auth.rate-limit.enabled`. There was only the one a minute: anyone could send someone emails all day.
- **`NoRetry`**, thrown by a job handler when another attempt can't work either ([jobs.md](docs/features/jobs.md#handlers)).
- **An app's other clients at its login server** ([external-auth.md](docs/auth/external-auth.md#settings)), such as its admin page's: `auth.external.other-client-ids`. A logout cuts their tokens at once too.
- **A newer Better Auth that needs a column more:** the backend says so when it starts, with the SQL to add.

### Changed

- **The quick start works as written,** on Windows too, up to a page that shows `Hello Ada` ([README](README.md#quick-start)), and goes on with [your first table](docs/get-started/first-table.md). CI types both, word for word, with the packages as npm gets them.
- **Temporal's types come with the client and the generated types:** `"esnext.temporal"` in the `lib` of your `tsconfig.json` is no longer needed.
- **`unobase new migration`** writes how to make a table of users' rows, as a comment.
- **`unobase compose exec postgres psql`** opens your database, without its name nor its account.
- **The `unobase` command says what to do when something is wrong** ([cli.md](docs/get-started/cli.md#running-a-project)): Docker isn't running, a port is in use, no database answers, the database has another password, a migration was edited after it ran. `up` ends with where each service is, `migrate` names the database, and `unobase --version` is new. The messages link to the documentation's pages.
- **`unobase db-reset` deletes the uploaded files too** (`storage.type: local`, in the Unobase folder's `data/`), as their rows are gone.
- **A SQL function's argument takes the JSON of its type** ([backend.md](docs/get-started/backend.md#arguments-and-results)): an object or a list given for a `text` is a `400`, no longer its JSON as a text. The errors name the argument: `height: invalid input syntax for type integer: "tall"`. Composite types, lists of them, lists of lists and domains over lists work. `null` is `NULL` for every type, and typed so for an argument whose default is `NULL`: run `unobase types`.
- **In external mode, the tabs of an app share one login** ([external-auth.md](docs/auth/external-auth.md#the-client)): a new tab is logged in, and logging out of one logs out of all.
- **A login server's tokens hold only what the app asked for** ([login-server.md](docs/auth/login-server.md#the-tokens)): the address with the scope `email`, the name with `profile`. An app in external mode needs `email` in `auth.external.scope`.
- **A division by zero in your SQL** is a `500`, in the backend's log, no longer the caller's `400`.
- **A provider login without cookies needs a `state`** ([social-login.md](docs/auth/social-login.md#without-cookies-a-mobile-app)): a random value of the app, which comes back with the code. Without it, someone could log your user in to their own account.
- **Newer libraries.** The packages ask for at least the versions we test: hono 5, nodemailer 11, better-auth 1.7.32, postgres 4.3, and Nx 24.2 for the plugin. In a Hono backend, `c.req.json()` is `unknown` now: write `c.req.json<{ name: string }>()` ([Hono's guide](https://github.com/honojs/hono/blob/main/docs/MIGRATION.md)). nodemailer refuses a malformed address it used to repair: check `email.from`.
- **Flyway 13.15,** and newer RustFS, Mailpit and Keycloak on your machine: `unobase migrate` downloads Flyway once more, `unobase up` the images.

### Removed

- **What nobody used in the packages.** `@unobase/auth`, `rpc`, `storage`, `realtime`, `jobs`, `email`, `openapi` and `admin` export their feature and the types a backend writes with, no longer their own parts (`AuthService`, `createMailer`, `S3FileStore`…).

### Fixed

- **A page on another subdomain could act for your user:** browsers send it the session cookie, and the SQL functions and your routes took it. It counts from your app's pages only now ([deployment](docs/deploy/README.md#b-the-api-on-its-own-origin)).
- **The `unobase` command could reach the wrong database** ([cli.md](docs/get-started/cli.md#running-a-project)):
  - **Two projects with the same name,** in two folders, shared one: `db-reset` in the second deleted the first one's data. The second is refused now.
  - **`unobase migrate --env staging`** migrated your own database, and said it was done. An option or an argument a command doesn't have is refused.
  - **`unobase up` with `UB_ENV=staging`** in the terminal migrated staging. It is always for this machine.
- **`unobase init`:**
  - **In a new project's own folder,** still empty, it took the folder above as the project. It says to make `unobase/` first.
  - **A `.gitignore` already there** was replaced.
  - **A `package.json` written by Windows PowerShell,** or an `nx.json` with comments, stopped it with a stack trace.
- **`unobase types --out a.ts --out b.ts`** wrote only the second file.
- **`unobase up` in a new project** asked "Are your locations set up correctly?" and printed all of Flyway's settings: it says that there is no SQL yet.
- **The backend's log:** without its database, how to start it, not `AggregateError`; `realtime()` without the HTTP server, what to write; without `email()`, that the accounts' emails wait.
- **An interrupted download of Flyway** stayed on the disk (up to 900 MB), and a failed one didn't say why.
- **SQL functions** at `/api/rpc`:
  - **A result with a column named `r`** gave that column instead of the rows.
  - **`char(2)` and `bit(4)` arguments** were cut to their first character.
  - **Startup said nothing:** the list of the functions and the warnings about their hints came with the first call. A misspelled, indented or repeated `@method` had no warning at all.
  - **An error answered to a `GET`** didn't tell a shared cache to keep it apart, nor did a `GET` allowed from another origin.
  - **In dev mode,** a connection lost while the backend checked a result made every later call fail until a restart, and `db-reset` could leave the old list of functions.
  - **A domain over another domain of numbers** was typed `string`, and the hints of a comment with Windows line endings showed in the API's documentation.
  - **A value given twice in a query string,** for an argument that is no list, was the first one without a word. It is a `400` now, as is a body nested too deeply (it was a `500`).
- **Realtime lost events:** when their number gained a digit (from 99 to 100, from 999 to 1000), the later ones were sent first and the others dropped. They are read in the order of the numbers now, not of their texts.
- **A role that requires two-factor** ([two-factor.md](docs/auth/two-factor.md#requiring-it)) didn't stop a session without its second step from using the live channels: the socket closes with `4403` now. Once the code is given, the client opens its connections again.
- **A page that stopped reading its events** (a phone asleep, a stopped tab) was never disconnected, and the backend kept all it missed in memory. It is, after 1000 events, and gets the rest when it comes back.
- **After the database was moved to another server, or restored to an earlier moment,** open pages received no more events, without knowing. They get `resync` now ([realtime.md](docs/features/realtime.md#delivery)).
- **Realtime in the backend:**
  - **Members who had left** could still show as present after the backend lost its connection to PostgreSQL for a moment. It sends the members again when it is back.
  - **A mistake in your `ub.realtime_authorize`** (a typo in a function's name) looked like a refusal, with nothing in the log. It is an error now.
  - **A backend restarted more than once an hour** never deleted the old events. It does so when it starts too.
  - **Many messages sent at once on a socket** while the database was slow all went into the backend's memory. They wait at the client now.
- **Jobs** ([jobs.md](docs/features/jobs.md)):
  - **A schedule with `*/2` as its day** (`0 3 */2 * *`) ran every day.
  - **A job in code longer than 5 minutes** was started again while it ran, then marked failed. It runs once now, however long it takes.
  - **`unique_key` could lose the last change:** one made while the job ran enqueued nothing. Another job is enqueued now, and runs after the first ([one job per key](docs/features/jobs.md#one-job-per-key)).
  - **A SQL handler got big numbers rounded** in its payload.
  - **A kind without a handler** (a typo) waited with nothing in the log. The backend says it after a minute.
  - **A backend restarted more than once an hour** never deleted the old jobs. It does so when it starts too.
- **Emails were given up after 75 seconds** without the mail server. They are tried 12 times now, over about 2 hours and a half, and a server that doesn't answer no longer holds the other jobs for minutes.
- **Emails of the accounts:**
  - **With `auth.require-verified-email`, someone who signed up with your address before you** could get your account their own password, when you opened the link. After signups with different passwords, the link now lets you choose one.
  - **Someone who made an account with your address at a login provider** that doesn't check it kept their way in after you reset the password. The reset removes it now, on an address never confirmed.
  - **Someone who signed up with your address and turned two-factor on** locked you out, even after a password reset. Turning it on needs a confirmed address now, as adding a passkey does (`403 EMAIL_NOT_VERIFIED`).
  - **A template of `email-change` with `{{ newEmail }}`** was never sent.
  - **A mistake in your `ub.auth_email`** made a password change or an account deletion answer `500`, though it was done, and other emails never left. The default text is sent now, with a warning in the log.
  - **A typo in a new address** couldn't be corrected for a minute: the answer said yes, and no email left.
  - **After the mail server was away,** login codes and links that had ended were still sent.
  - **The email to a new address** spoke of an account just created.
- **Realtime in the browser:**
  - **After a sleep or a change of network,** a page could wait for events forever. Its client connects again after a minute without anything from the backend, and gets what it missed.
  - **An error in one of your handlers** was hidden, and made the client connect again while the other handlers missed the event. It is in the console now, and changes nothing else.
  - **In [external mode](docs/auth/external-auth.md#realtime-with-short-tokens),** live channels could stop for good after a sleep, and events after the login server was away. Both open again with the next token.
- **Files** ([storage.md](docs/features/storage.md#deleting)):
  - **A file deleted while the storage failed** was gone from the user's list, but its content stayed for good, a public one still readable. It is removed as soon as the storage is back.
  - **The files of a user deleted in SQL** stayed in the storage. Their contents go now, as for a row of `ub.files` deleted in SQL.
  - **An upload took 6 to 7 times its size in memory,** 3 times now.
  - **Each public file served by the backend** made PostgreSQL read the whole table of the files.
  - **A user's files** didn't tell a shared cache in front of the backend not to keep them.
- **With a mail provider's login in `unobase.yaml`,** every `unobase` command stopped on the developer's machine, asking for its variables: `unobase init` now writes `username:` and `password:` empty in `unobase-local.yaml`. In a project you have already, add them under `email.smtp`.
- **A sign-up that failed halfway** left a user without a way to log in. Better Auth now writes in transactions.
- **Login with a provider** ([social-login.md](docs/auth/social-login.md)):
  - **`auth.require-verified-email`** didn't count for it: an address nobody had confirmed was logged in.
  - **The same login sent twice at once** could link the provider twice, and it no longer opened the account. The table refuses it now.
  - **The last way to log in:** with `auth.password-login: false`, the only one that worked could be removed; with a passkey or email login, one that wasn't the last couldn't.
  - **With `auth.password-login: false`,** a password could still be reset and changed.
  - **The page after a login without cookies** logged out a user already in that browser, and put a code for their account in the address.
  - **5 minutes** at the provider were the limit in a browser, not 10.
  - **An OpenID Connect provider that doesn't answer** sent a login without cookies to `undefined`. A wrong Apple key stops the start with the name of its setting.
- **An app as the login server of others** ([login-server.md](docs/auth/login-server.md)):
  - **A role that requires two-factor** didn't stop a user without it from logging in to the apps. They come to the login page first, to set it up.
  - **A tab duplicated, or a page reloaded in a hurry,** logged the user out of the app on all their devices.
  - **Too many refreshes from one address** (`429`, a small office) logged users out.
  - **An account deleted, then made again with the same address,** was locked out of the apps it had used (`409 email_taken`). It is a new user there now.
  - **"Confirm logout"** ended on raw JSON instead of the app.
  - **With another `auth.secret`,** every app's login failed with an empty `500`. The backend doesn't start, and says why.
  - **A user deleted in an app's database** still counted as logged in there until the backend restarted.
- **Over HTTPS, a login with a provider didn't log in:** the browser came back as a visitor.
- **Two-factor couldn't be set up after a provider login** in a browser, nor its second step counted.
- **Many email logins at once, or many wrong two-factor codes, froze the backend** until a restart: each waited for a database connection another one held.
- **With `auth.require-verified-email`, signing up with an address already used** emailed a link that didn't work, with no limit; a user who lost their link couldn't get another.
- **A database error looked like a logout** (`401`): it is a `500` now, and the user stays logged in.
- **Another site's page could log a visitor into its own account.**
- **The cookie expired 30 days after the login,** even for a user active every day.

## 0.13.0 (2026-12-23)

### Breaking: the database's schemas

| Schema | Holds | At `/rpc` |
| --- | --- | --- |
| `fn` | The API's functions | Yes, the only one |
| `ub` | The framework's tables and functions, your hooks and SQL job handlers | Never |
| `public` and any other | Your tables and helper functions, organized as you want | Never |

A function created without a schema goes in `public`: until now it was exposed only if it said `public.`, now only if it says `fn.`. The addresses (`/rpc/<name>`) and the client don't change.

Requests and your backend get rights only on the tables the migration account owns, no longer on every table outside `ub`: one given to another account (`ALTER TABLE … OWNER TO …`), or created with one, needs its own `GRANT` ([how](docs/database/database-structure.md#handled-by-the-framework)).

**A database made with 0.12 or before can't be upgraded.** Create a new one: locally `unobase db-reset`, **which deletes its data**, then `unobase up`.

In your SQL, and in your backend's:

| Before | Now |
| --- | --- |
| `public.my_function()` | `fn.my_function()` |
| `protected.my_table`, `protected.my_helper()` | `public.my_table`, `public.my_helper()`, or your own schema |
| `protected.realtime_authorize`, `protected.realtime_presence_state`, `protected.auth_email`, `protected.job_<kind>` | the same names in `ub` |
| `ub_auth.…`, `ub_storage.…`, `ub_realtime.…` | the same names in `ub` |
| `ub_jobs.enqueue`, `schedule`, `unschedule` | `ub.enqueue_job`, `ub.schedule_job`, `ub.unschedule_job` |
| `ub_email.send`, `send_to_user` | `ub.send_email`, `ub.send_email_to_user` |

In this order: the hooks to `ub.`, then `public.` to `fn.`, then the other `protected.` to `public.`. `unobase migrate` warns about a hook outside `ub`: the framework would never call it, and without `realtime_presence_state` it stores what the page sent, unchecked. In `unobase.yaml`, the names under `types.names` follow (`protected.ticket` is `public.ticket`), then run `unobase types` again.

### Breaking: one database role for requests

Every request runs as the PostgreSQL role `ub_caller`, set by the framework, with or without a login. The roles `anon` and `authenticated` are gone: they had the same rights, and `ub.user_id()` says who is asking (null for an anonymous visitor).

- **In your SQL:** a policy or a grant that names one of them (`TO authenticated`) no longer works. In a policy, drop the `TO …` and check `ub.is_authenticated()` (or `ub.is_anonymous()`); in a grant, name `ub_caller`.
- **A job without a login** has `runAs: 'anonymous'` (was `'anon'`).

### The same login and role checks in SQL and in code

| | In your SQL | In your backend's code |
| --- | --- | --- |
| A user is logged in | `ub.is_authenticated()` | `isAuthenticated()` |
| A visitor | `ub.is_anonymous()` | `isAnonymous()` |
| The user has the role | `ub.has_role('admin')` | `hasRole('admin')` |
| Refuse without the role | `PERFORM ub.require_role('admin')` | `requireRole('admin')` |

- **In code**, they are on the request, next to `requireUser()` (`c.var.unobase.hasRole('admin')` in Hono: [your backend](docs/get-started/backend.md)).
- **Outside a request** (the backend's own work, a migration), `ub.is_authenticated()` and `ub.is_anonymous()` are both false.
- **`PERFORM ub.require_role('admin')`** refuses a caller without the role, with the 403 of `requireRole('admin')`. It replaces `IF NOT ub.has_role('admin') THEN RAISE … END IF`. `ub.has_role` stays, for policies and conditions.

### A warning for a function left open to visitors

Deleting a function's comment from its SQL file, or commenting it out, doesn't close the function: PostgreSQL keeps the comment, `@public` included, so visitors can still call it. `unobase migrate` now warns about it. To close the function, write the comment again without `@public` ([who may call](docs/get-started/backend.md#who-may-call-public)).

### Breaking: old forms removed

- **The email hook has one form:** `ub.auth_email(kind text, link text, code text)`. One with only `(kind, link)` isn't called: add the third argument (the login code, null for the other emails). `unobase migrate` warns about it, as about any hook with other arguments than the framework's.
- **Old names are unknown, like any typo,** without a message naming the new one: the commands `api-types` and `db-types`, `migrate --flyway`, and the keys `api-types`, `db-types` and `ports` of `unobase.yaml`. Files in `db/policies/` are no longer refused: Flyway doesn't run them.

### `unobase migrate` without Docker

With `migrate.runner: download`, `unobase migrate` stopped on a machine without Docker: it asked Docker Compose for the project's services first. Now only `migrate.runner: docker` needs Docker, so a server without it can migrate its database ([the two runners](docs/database/migrations.md#two-runners-migraterunner)).

## 0.12.0 (2026-12-22)

### Breaking changes for backend applications

Upgrade the `@unobase/*` packages together. Each framework now owns its server, routing and shutdown. Pass your existing configuration and features directly to the integration. No database migration or client API change is required for this refactor.

| Application | Entry point | Startup and shutdown |
| --- | --- | --- |
| Hono | `await mountUnobase(app, options)` from `@unobase/hono` | Register routes, call `await unobase.start()`, then listen with Hono's Node server. On shutdown: `server.close(() => void unobase.close())`, then `void unobase.stop()`. |
| Express | `await mountUnobase(app, options)` from `@unobase/express` | Install before body parsers and routers. Call `await unobase.start()` before listening. On shutdown: `server.close(() => void unobase.close())`, then `void unobase.stop()`. |
| Fastify | `await app.register(unobasePlugin, options)` from `@unobase/fastify` | Register before routes. Fastify runs the lifecycle through `app.listen()` and `app.close()`. |
| NestJS on Node HTTP, Express or Fastify | `UnobaseModule.forRoot(options)` from `@unobase/nestjs` | Import once in the root module. Nest manages startup and shutdown. Enable shutdown hooks for process signals. |
| Standalone worker or script | `await createUnobase(options)` from `@unobase/core` | Call `await unobase.start()` and `await unobase.close()`. |

Use `UnobaseOptions` for configuration and `Unobase` for the running instance. Feature hooks receive a `FeatureContext`. Hono and Express return the instance directly, so use `unobase.config.port` to access the configured port.

For NestJS on native Node HTTP, install `@nestjs/platform-node` and pass `new NodeAdapter()` to `NestFactory.create()`. The module has no Express or Fastify dependency. See the [NestJS example](docs/get-started/backend.md#nestjs).

Remove calls to `createBackend()`, `unobase(backend)` and the Unobase adapters' `serve()`. The `handleSignals` option and the `RunningBackend`, `ServeOptions` and `NestExpressApp` types have been removed. Hono's own `serve` comes from `@hono/node-server`. For realtime in Hono or Express, create the HTTP server first and pass it to `await unobase.start(server)` before listening.

The adapters' `serve()` no longer installs the JSON error and not-found handlers: install them yourself, after your routes. Hono: `app.onError(unobaseErrorHandler(unobase))` and `app.notFound(unobaseNotFoundHandler())`. Express: `app.use(unobaseNotFoundHandler())` then `app.use(unobaseErrorHandler(unobase))`. Fastify: `app.setErrorHandler(unobaseErrorHandler(app.unobase))` and `app.setNotFoundHandler(unobaseNotFoundHandler())`. The NestJS module answers `ApiError` and PostgreSQL errors itself; Nest's exceptions, unknown paths and bugs keep Nest's answers. Remove the Express adapter's `errorFilter`.

In Hono and Express, a route added before `mountUnobase` now stops the startup, as it already did in Fastify: it would run without the access rule.

### Request identity and SQL

Use `c.var.unobase` in Hono, `req.unobase` in Express and `request.unobase` in Fastify. The table calls this object `caller`.

| Removed helper or field | Replacement |
| --- | --- |
| `stateOf(req)` | `caller` |
| `userOf(req)` | `caller.user` |
| `requireUser(req)` | `caller.requireUser()` |
| `requireRole(req, role)` | `caller.requireRole(role)` |
| `db.asUser(user.id, work, sqlOptions(req))` in a route | `caller.db.transaction(work)` |
| `backend.store` and `backend.mailer` | `backend.storage` and `backend.email` |

For a route guard, import `roleGuard` from the Hono, Express or Fastify adapter and call `roleGuard('admin')` when declaring the route. Inside a handler, `caller.requireRole('admin')` checks the current user immediately.

NestJS controllers can use `@CurrentUser()` and `@Roles('admin')`. Inject `UnobaseDb` into services. The request database carries the caller's ID, roles and two-factor status into each transaction. It requires a signed-in user even on public routes. Keep `auth()` in your features for the default login requirement. Existing `publicRoutes` rules still apply.

See the [framework examples](docs/get-started/backend.md#frameworks) and [SQL migration guide](docs/get-started/sql-to-node.md).

### Authentication email templates

Set [`email.templates`](docs/features/email.md#built-in-emails) in `unobase.yaml` to customize any of the seven built-in authentication emails. Supply a subject, plain text, inline HTML or an HTML file. Run `unobase migrate` to refresh the SQL functions and `unobase backend-config` to embed the templates. Existing `protected.auth_email` results take precedence.
