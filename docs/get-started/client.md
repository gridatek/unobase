# TypeScript Client

> Status: built, published on npm as `@unobase/client`, with the other packages and their version.

See also: [backend.md](backend.md) · [Logging in](#logging-in-better-auths-client) · [authentication.md](../auth/authentication.md) · [storage.md](../features/storage.md)

`framework/packages/client` (`@unobase/client`) is a small TypeScript client for the Unobase HTTP API. Frontends use it instead of writing `fetch` calls by hand. It's optional: the API is plain HTTP, so any language or tool can call it directly.

- **No dependencies.** It uses the standard `fetch`, `FormData` and `Blob`.
- **Runs anywhere `fetch` exists:** the browser (Angular, React, anything) and Node (scripts, tests, a server-side app).
- **Framework-neutral.** It isn't tied to Angular. The demo wraps it in a small Angular service (`projects/demo/frontend/src/app/api.ts`).
- **Generic.** It knows nothing about a specific project. SQL functions are called by name and can be typed with a map (see [Typed functions](#typed-functions)).

## Usage

```bash
npm install @unobase/client better-auth
```

```ts
import { createClient, UnobaseError } from '@unobase/client';

const client = createClient(); // same origin; or createClient({ backendUrl: 'https://api.example.com' })

const projects = await client.rpc('list_my_projects'); // POST /api/rpc/list_my_projects
await client.rpc('create_project', { project_name: 'Hello' });
await client.rpc('list_my_projects', {}, { method: 'GET' }); // another method the function answers (@method)

const file = await client.storage.upload(input.files[0]); // POST /api/storage/files
const blob = await client.storage.download(file.id);
const avatar = await client.storage.upload(photo, { public: true }); // public: read straight from the storage
const src = avatar.url; // ready for <img src>

const stats = await client.get<ProjectStats>('/api/project-stats'); // a route of your own

try {
  await client.rpc('create_project', { project_name: '' });
} catch (e) {
  if (e instanceof UnobaseError) console.log(e.status, e.code, e.message); // 400 invalid_input …
}
```

For GET calls, omit an argument or pass `undefined` to use its SQL default. An empty list becomes `?tags=`. The client rejects `null`, `NaN`, an infinite number, an object, a list containing one of them, and a list containing only one empty string because the query string would change their meaning. Use QUERY or POST for those values if the function supports it, but for `NaN`, infinite numbers and an invalid `Date`: JSON writes them as `null`, so no method can send them.

An argument that is a text also takes [`Temporal`'s values](../database/dates.md#in-the-app): a `ZonedDateTime` is sent as its moment in UTC.

| API | Endpoint |
|---|---|
| `authOptions`: for Better Auth's client, on this client's session ([below](#logging-in-better-auths-client)) | `/api/auth/*` |
| `authConfig({ signal? })` → the ways to log in that are on, for the login page | `GET /api/auth/config` |
| `onLoggedOut(handler)` → remover: the session ended without a logout here (a call answered 401: logged out on another device, in another tab, or on the login server; a refused refresh; another user logged in in another tab) ([below](#session-cookie-or-token)) | — |
| `external`: `login()`, `logout()`, `user()`, `loginError()` in [external mode](../auth/external-auth.md#the-client); else `null` | — |
| `rpc(name, args?, { method?, signal? })` | `POST /api/rpc/<name>`, or another [method](backend.md#methods-method) the function answers |
| `storage.upload(blob, name?)` or `upload(blob, { name?, public?, signal?, onProgress? })` (over 8 MB, [it goes on after a cut](../features/storage.md#large-files)) / `list({ before?, signal? })` → `{ files, older }`, [100 at a time](../features/storage.md#listing) / `download(id)` / `delete(id)` | `/api/storage/files` |
| `storage.publicUrl(path)`: build a URL when you only have a `path` ([storage.md](../features/storage.md#example-a-profile-picture)) | `<storageUrl>/<path>`, or the backend's `/api/storage/public/<path>` |
| `get(path)` / `post(path, body?)` / `put` / `patch` / `delete` / `request(method, path, body?)` | Any path, e.g. `/api/...` (typed when the project spec describes it, see below) |
| `send(method, path, body?)` → the `Response`, for an answer that isn't JSON | Any path |

Errors come back as `UnobaseError` with `status` (HTTP), `code` (e.g. `forbidden`, `function_error`) and `message`. Which SQL error gives which: [backend.md](backend.md#sql-errors). When a SQL constraint refused the value, `constraint` is its name:

```ts
try {
  await client.rpc('create_project', { project_name: name });
} catch (e) {
  if (e instanceof UnobaseError && e.constraint === 'projects_name_key') show('This name is taken');
  else throw e;
}
```

A function's own error code is `code`: after `RAISE EXCEPTION 'Out of stock' USING ERRCODE = 'SH001'`, `e.code === 'SH001'`.

- **`not_json`:** something else than the API answered, most often the frontend's own page: `backendUrl` is wrong, or the proxy doesn't forward `/api`.
- **No answer at all** (no network, the backend is down) is `fetch`'s own error, a `TypeError`, not a `UnobaseError`.

### Something went wrong: `requestId`

A bug in the backend is an `internal_error`, without its cause. `requestId` is the number to look for in [the backend's log](backend.md#the-error-a-user-tells-you-about-requestid):

```ts
if (e instanceof UnobaseError && e.requestId) show(`Something went wrong. Tell us this number: ${e.requestId}`);
```

It is there only when the log says more than the message. An error that you wrote (`Out of stock`) has none.

### Too many calls: `retryAfter`

Past [a function's limit](backend.md#how-many-calls-rate-limit), the error is a `too_many_requests`, with the seconds to wait:

```ts
if (e instanceof UnobaseError && e.retryAfter) show(`Try again in ${e.retryAfter} seconds`);
```

### Sending a call again: `key`

Without an answer, the app can't know whether the call did its work. With a `key`, last, it can send it again: the work is done once, and each call has the first one's answer ([how](backend.md#a-call-sent-twice-idempotency-key)). It never does so by itself.

```tsx
const [key, setKey] = useState(() => crypto.randomUUID()); // for this order

async function order() {
  try {
    await client.rpc('place_order', { product_id }, { key });
    setKey(crypto.randomUUID()); // the next one is another order
  } catch (e) {
    show(e instanceof UnobaseError ? e.message : 'No network: try again'); // the same key, so never two orders
  }
}
```

`client.post('/api/orders', order, { key })` too, on a route that uses `ub.db.once`. For logged-in users only.

### Cancelling a call: `signal`

Every call takes the [`signal`](https://developer.mozilla.org/docs/Web/API/AbortSignal) that `fetch` does, last: a search the user types over, a page they left. The call then fails with an `AbortError`, and a SQL function still running is stopped.

```ts
useEffect(() => {
  const leave = new AbortController();
  client.rpc('search_projects', { query }, { signal: leave.signal }).then(setProjects, (e) => {
    if (e.name !== 'AbortError') show(e.message);
  });
  return () => leave.abort();
}, [query]);

await client.get('/api/project-stats', { signal: AbortSignal.timeout(5000) }); // 5 seconds, then a TimeoutError
```

## Logging in: Better Auth's client

Accounts and logins are [Better Auth's](../auth/better-auth.md), with its own client. `client.authOptions` puts both clients on one session:

```ts
import { createClient, loadConfig } from '@unobase/client';
import { createAuthClient } from 'better-auth/client'; // or better-auth/react, /vue, /svelte, /solid
import { twoFactorClient } from 'better-auth/client/plugins';

export const client = createClient(await loadConfig()); // config.json, below
export const authClient = createAuthClient({ ...client.authOptions, plugins: [twoFactorClient()] });

await authClient.signUp.email({ email: 'me@example.com', password: 'a-long-password', name: 'Ada' });
await client.rpc('list_my_projects'); // as that user
const { data: session } = await authClient.getSession(); // session.user, or null when not logged in
await authClient.signOut();
```

- It answers `{ data, error }` instead of throwing: `error.code`, `error.message`.
- **A plugin per way to log in** that your backend has on: `emailOTPClient` and `passkeyClient` ([passwordless.md](../auth/passwordless.md)), `twoFactorClient` ([two-factor.md](../auth/two-factor.md)), `oauthProviderClient` ([login-server.md](../auth/login-server.md#the-login-page)), and [your backend's own](../auth/plugins.md).
- **The user's roles** are in `session.user.roles`; Better Auth doesn't know their type: `session.user as User`, with `User` from `@unobase/client`.
- **The pages ready made:** [Better Auth UI](https://github.com/better-auth-ui/better-auth-ui) for React, on this client (`projects/react`). Its pages are at `/auth/*`, `/settings/*`, `/organization/*` and `/admin/*` of your frontend (send `/reset-password`, the backend's [default page](../auth/authentication.md#email-verification-and-password-reset) for a new password, to `/auth/reset-password`), the backend's endpoints at `/api/auth/*`: both fit on one address.
- Without cookies (token mode), a login that takes two calls needs a client that keeps cookies between them: two-factor and passkeys work in cookie mode.

## Runtime configuration (`config.json`)

A frontend shouldn't bake the backend's URL into its build: read it at startup, so one build serves every environment ([deployment.md](../deploy/README.md#the-frontend)). The frontend doesn't read `unobase.yaml`: **`npx unobase frontend-config`**, in the Unobase folder, writes `config.json` from it, in its [app](configuration.md#the-apps)'s `config-dir` ([cli.md](cli.md#running-a-project)). Run it before starting the frontend, and again after changing `unobase.yaml`; for a deployment, before the build, with `--env production`: the build has it with the rest of `public/`.

```yaml
# unobase/unobase.yaml
apps:
  web:
    type: frontend
    config-dir: ../frontend/public
```

**Keep `config.json` out of Git** (`frontend/public/config.json` in `.gitignore`, as in [frontend and backend apart](frontend-and-backend-apart.md#the-backend)): it is generated, for one environment. Committed, it would be your machine's, and a deployment that doesn't write its own would send its users' browsers to `localhost`. Without the file, the app takes the page's own address.

**One build for several environments:** run the command after the build instead, with the build as that environment's folder, in its own file. With Nx too, when the build writes this machine's `config.json` first ([cli.md](cli.md#nx)):

```yaml
# unobase/unobase-production.yaml
apps:
  web:
    config-dir: ../frontend/dist   # the build (Angular: ../frontend/dist/<project>/browser)
```

```ts
import { createClient, loadConfig } from '@unobase/client';

const config = await loadConfig(); // /config.json
const client = createClient(config);
```

- The file is read at the site's root, whichever of the app's pages is opened, without caching. An app in a folder (`example.com/shop/`): where the page's `<base href>` says (Angular's `--base-href`), or at the address you give: `loadConfig(import.meta.env.BASE_URL + 'config.json')` with Vite. A missing file (404, or the HTML page a static host returns instead) means the defaults: `backendUrl` and `storageUrl` empty, so the client calls the backend on the same origin and uses it for `client.storage.publicUrl(path)`. URLs returned by the API already use the backend's `storage.public-url` setting.
- In Angular, read it before bootstrapping and provide it to the services: see `projects/demo/frontend/src/main.ts` and `app/api.ts`.
- `app`: this app's name in `unobase.yaml`, which the client sends with a login or a password reset: with several frontends, the links in the emails its users ask for open it, with [the emails it uses](../features/email.md#a-different-email-for-each-app). Without `config.json`: `createClient({ app: 'dashboard', backendUrl })`.
- `defaultLocale`: the project's `default-locale`, for your pages to start in the same language as the emails ([translations.md](../features/translations.md)). Empty when it isn't written.
- `devMode`: Unobase's dev mode (`UB_DEV_MODE`), for the app's own dev tools; `frontend-config` reads the variable where it runs: `UB_DEV_MODE=true npx unobase frontend-config`. Not the build's mode: that's your framework's (Angular's `isDevMode()`).
- Cookie mode with a backend on another origin needs the same site (`app.example.com` and `api.example.com`) and the frontend among your [apps](configuration.md#the-apps) (the backend allows its address); across sites, use token mode.

### The dev server: its port and its proxy

On your machine, the page and the API have one address, as in most deployments: the backend's `url` is the frontend's, and the frontend's dev server forwards `/api` to the backend. Give it both ports of `unobase/unobase-local.yaml` (`apps.web.url`, `apps.api.port`):

```ts
// Vite (React, Vue, Svelte…): vite.config.ts
export default defineConfig({
  server: { port: 10100, proxy: { '/api': { target: 'http://localhost:10101', ws: true } } },
});
```

```jsonc
// Angular: proxy.conf.json, with "port": 10100 and "proxyConfig" in the serve target's options
{ "/api": { "target": "http://localhost:10101", "ws": true } }
```

- **`ws`** is for [realtime](../features/realtime.md#infrastructure).
- **On another port,** the emails' links and the logins with a provider go to the frontend's `url`, where nothing answers.
- **Without a proxy,** write `url: http://localhost:10101` under `api` in `unobase-local.yaml`, then run both `npx unobase frontend-config` and `npx unobase backend-config`, and restart the backend. It then takes calls from your frontends' `url` only: from any other address, the browser says they are blocked by CORS.

## Session: cookie or token

| Mode | Default when | How it works |
|---|---|---|
| **`cookie`** | Running in a browser, its web workers too | The backend sets an HttpOnly session cookie, the only thing that opens the session: the page's scripts can't read it, and what Better Auth's client gives them (`session.token`) isn't accepted in its place. |
| **`token`** | Running elsewhere (Node, tests) | The client keeps the token of the signup or login in memory and sends `Authorization: Bearer <token>`. |

To force a mode, pass `createClient({ auth: 'cookie' | 'token' })`. In token mode, a saved token can be reused with `createClient({ token })` (in a browser, `createClient({ auth: 'token', token })`: cookie mode refuses one, which it would never send), or read and changed with `client.token` (realtime follows). It is the `set-auth-token` header of the login's answer, which the client reads for you: the one in Better Auth's results (`session.token`, `listSessions()`) names a session, it doesn't open it.

**`client.onLoggedOut`** says that the user's session ended elsewhere, at the next call: show the login. In cookie mode, the client has to know there was a user: they logged in on this page, or your app asked Better Auth's client for the session (`getSession()`, `useSession()`), as most do when they open. A visitor's 401 calls nothing.

**A login or a logout in another tab** (cookie mode): the browser has one cookie, so this tab's calls follow at once. The client knows once Better Auth's client has read the session: it then calls `onLoggedOut` when its user isn't there anymore, and the channels are the new user's, or closed. `useSession()` reads it again when the tab is looked at. With `getSession()`, ask again yourself, on `visibilitychange` for example.

A backend in [external mode](../auth/external-auth.md#the-client) (accounts on a login server such as Keycloak) takes a third mode, **`external`**: `client.external.login()` goes to the login server and back, and the client sends its access token as a Bearer token, refreshed before it expires. `client.authConfig()` (`GET /api/auth/config`) tells which mode the backend is in.

## Typed functions

`unobase types` writes the project's types from its database ([types.md](../database/types.md)). Give them to the client, and `rpc` checks names, arguments and results at compile time:

```ts
import type { Database, Tables } from './types';

const client = createClient<Database>();
const projects = await client.rpc('list_my_projects'); // Tables<'projects'>[]
client.rpc('create_project'); // ✗ compile error: project_name is required
```

Dates are the text PostgreSQL gives in JSON, `'2026-12-18T14:32:40.038123+00:00'`: `new Date(project.created_at)`. `bigint` and `numeric` are numbers ([all the values](../database/types.md#values-in-javascript)).

Without types, `createClient()` calls any function, and its result is `unknown`.

## Your own routes

`get`, `post`, `put`, `patch` and `delete` call any path of the backend, with the user's session. Give the call the type of its answer; without one, it is `unknown`:

```ts
// shared/routes.ts: written once, for the backend and the frontend
export interface ProjectStats {
  projectCount: number;
}

// backend
return c.json<ProjectStats>({ projectCount: Number(row!.count) });

// frontend
const stats = await client.get<ProjectStats>('/api/project-stats');
await client.post('/api/notes', { text: 'Hello' });
```

The type is your word: nothing checks that the route answers it. In a monorepo, one shared file keeps both sides the same, as the demo's `projects/demo/shared/routes.ts`. For a row of a table, use the generated types: `client.get<Tables<'projects'>[]>(…)`.

## Realtime

The app joins a channel, and hears from your backend at once ([realtime.md](../features/realtime.md)). Usually, to load its data again:

```ts
const channel = client.channel('user'); // the logged-in user's own, on all their devices

channel.onJoined(loadProjects); // at first, and after a lost connection
channel.on('project_created', loadProjects);

channel.leave(); // when this part of the app closes
```

In a channel of several users, it also sends to the others, and sees who is there:

```ts
const lobby = client.channel('room:lobby');

lobby.on('message', ({ text }: { text: string }, { from }) => show(text, from));
form.onsubmit = () => lobby.send('message', { text: input.value }); // to the others, or to your backend's onMessage

lobby.onJoined(() => lobby.track({ name: 'Ada' })); // show me to the others
lobby.onMembers((members) => showOnline(members.map((m) => m.state)));
```

Every channel but `user` is in [your backend's list](../features/realtime.md#channels), which says who may join it. In a [public](../features/realtime.md#public-channels) one, anyone may listen, with nobody logged in too.

The changes of a table can come to a channel by themselves, with [one line of SQL](../features/realtime.md#following-a-table).

One connection for all the channels. It comes back by itself, with what your backend saved meanwhile, closes on logout and opens again on login, or at once as a visitor for the public channels.

## In the workspace

Projects in the monorepo use the **local** client, so a change in `framework/packages/client` is tested by the demo in the same commit, before any release.

- **npm workspaces:** the root `package.json` lists `framework/packages/client` under `workspaces` and depends on `"@unobase/client": "*"`. npm links `node_modules/@unobase/client` to `framework/packages/client`. Projects import `@unobase/client` like any npm package, exactly as an outside project would.
- **Nx sees the dependency:** `demo-frontend` and `demo-e2e` depend on `client` in the project graph, so `nx affected` includes them when the client changes.
- **Resolution:**
  - TypeScript (typecheck, editor) uses the `unobase` export condition, enabled by `customConditions` in `tsconfig.base.json`, and reads `framework/packages/client/src` directly, with no build needed. Outside users' tools ignore this condition.
  - The Angular build and Node (Playwright) read the compiled `framework/packages/client/dist`. Nx builds the client first: the frontend's `build` and `serve`, and the `e2e` target, depend on `client:build`.
  - While `nx serve demo-frontend` is running, rebuild the client (`nx run client:build`) to pick up client changes.
- **What users install is checked at release:** the publish workflow installs the packed package in a clean folder and imports it before publishing.
- `nx run client:build` compiles it to `framework/packages/client/dist`. CI builds and typechecks it on every push.

## Publishing to npm

Published as **`@unobase/client`** (MIT), **with every other package and the same version** ([cli.md](cli.md#publishing)): the release workflow (`.github/workflows/publish-packages.yml`) builds it (`tsconfig.lib.json`), installs the packed tarball in a clean folder and imports it, then publishes it with npm provenance. Its `package.json` is the published one (`dist` and `src`).

## Tests

The client is tested against the real backend, with no mocks:

- **`client` Playwright project** (`projects/demo/e2e/tests/client`): runs in Node in token mode. It covers auth, typed and untyped RPC, errors, cancelled calls, the backend's own routes and storage (text and binary files), and cookie mode's session that ended elsewhere.
- **External mode, in the tabs of an app:** `framework/packages/auth/test/external.it.ts`: a new token for a call, another user who logs in meanwhile, a login that fails on the way back.
- **`ui` Playwright project**: covers cookie mode, because the demo frontend uses the client in the browser. The React example's (`projects/react/e2e/tests/client.spec.ts`): `config.json` from any page, and a web worker.
- **With Better Auth's client:** `framework/packages/auth/test/client.it.ts`: guests, cookie mode, a call cancelled while an error arrives, a second step passed later, and the realtime connection that follows.
- **CI typecheck:** `nx run-many -t typecheck` also checks the `@ts-expect-error` lines, which prove that wrong function names and arguments fail to compile.
