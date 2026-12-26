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
const src = client.storage.publicUrl(avatar.path); // <storageUrl>/<path>, for an <img src>

const stats = await client.get('/api/project-stats'); // custom endpoint, typed by the project spec

try {
  await client.rpc('create_project', { project_name: '' });
} catch (e) {
  if (e instanceof UnobaseError) console.log(e.status, e.code, e.message); // 400 invalid_input …
}
```

| API | Endpoint |
|---|---|
| `authOptions`: for Better Auth's client, on this client's session ([below](#logging-in-better-auths-client)) | `/api/auth/*` |
| `authConfig()` → the ways to log in that are on, for the login page | `GET /api/auth/config` |
| `onLoggedOut(handler)` → remover: the session ended without a logout here (a call answered 401: logged out on another device, in another tab, or on the login server; a refused refresh) ([below](#session-cookie-or-token)) | — |
| `external`: `login()`, `logout()`, `user()`, `loginError()` in [external mode](../auth/external-auth.md#the-client); else `null` | — |
| `rpc(name, args?, { method?, signal? })` | `POST /api/rpc/<name>`, or another [method](backend.md#methods-method) the function answers |
| `storage.upload(blob, name?)` or `upload(blob, { name?, public?, signal? })` / `list()` / `download(id)` / `delete(id)` | `/api/storage/files` |
| `storage.publicUrl(path)`: a public file's URL, from its `path` ([storage.md](../features/storage.md#example-a-profile-picture)) | `<storageUrl>/<path>`, or the backend's `/api/storage/public/<path>` |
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
import { createClient } from '@unobase/client';
import { createAuthClient } from 'better-auth/client'; // or better-auth/react, /vue, /svelte, /solid
import { twoFactorClient } from 'better-auth/client/plugins';

export const client = createClient({ backendUrl });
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

A frontend shouldn't bake the backend's URL into its build: read it at startup, so one build serves every environment ([deployment.md](../deploy/README.md#the-frontend)). The frontend doesn't read `unobase.yaml`: **`npx unobase frontend-config`**, in the Unobase folder, writes `config.json` from it, in the folder `frontend.config-dir` names ([cli.md](cli.md#running-a-project)). Run it before starting the frontend, and again after changing `unobase.yaml`; for a deployment, before the build, with `--env production`: the build has it with the rest of `public/`.

```yaml
# unobase/unobase.yaml
frontend:
  config-dir: ../frontend/public
```

**Keep `config.json` out of Git** (`frontend/public/config.json` in `.gitignore`, as in the [quick start](../../README.md)): it is generated, for one environment. Committed, it would be your machine's, and a deployment that doesn't write its own would send its users' browsers to `localhost`. Without the file, the app takes the page's own address.

**One build for several environments:** run the command after the build instead, with the build as that environment's folder, in its own file. With Nx too, when the build writes this machine's `config.json` first ([cli.md](cli.md#nx)):

```yaml
# unobase/unobase-production.yaml
frontend:
  config-dir: ../frontend/dist   # the build (Angular: ../frontend/dist/<project>/browser)
```

```ts
import { createClient, loadConfig } from '@unobase/client';

const { backendUrl, storageUrl, devMode } = await loadConfig(); // /config.json
const client = createClient({ backendUrl, storageUrl });
```

- The file is read at the site's root, whichever of the app's pages is opened, without caching. An app in a folder (`example.com/shop/`): where the page's `<base href>` says (Angular's `--base-href`), or at the address you give: `loadConfig(import.meta.env.BASE_URL + 'config.json')` with Vite. A missing file (404, or the HTML page a static host returns instead) means the defaults: `backendUrl` and `storageUrl` empty, the backend on the same origin, which also serves the public files.
- In Angular, read it before bootstrapping and provide it to the services: see `projects/demo/frontend/src/main.ts` and `app/api.ts`.
- `devMode`: Unobase's dev mode (`UB_DEV_MODE`), for the app's own dev tools; `frontend-config` reads the variable where it runs: `UB_DEV_MODE=true npx unobase frontend-config`. Not the build's mode: that's your framework's (Angular's `isDevMode()`).
- Cookie mode with a backend on another origin needs the same site (`app.example.com` and `api.example.com`) and `frontend.url` set to the frontend's address (the backend allows its origin); across sites, use token mode.

### The dev server: its port and its proxy

On your machine, the page and the API have one address, as in most deployments: `backend.url` is `frontend.url`'s, and the frontend's dev server forwards `/api` to the backend. Give it both ports of `unobase/unobase-local.yaml` (`frontend.url`, `backend.port`):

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

- **`ws`** is for the [live channels](../features/realtime.md#live-channels-websocket).
- **On another port,** the emails' links and the logins with a provider go to `frontend.url`, where nothing answers.
- **Without a proxy,** write `backend.url: http://localhost:10101` in `unobase-local.yaml`, then run both `npx unobase frontend-config` and `npx unobase backend-config`, and restart the backend. It then takes calls from `frontend.url` only: from any other address, the browser says they are blocked by CORS.

## Session: cookie or token

| Mode | Default when | How it works |
|---|---|---|
| **`cookie`** | Running in a browser, its web workers too | The backend sets an HttpOnly session cookie, the only thing that opens the session: the page's scripts can't read it, and what Better Auth's client gives them (`session.token`) isn't accepted in its place. |
| **`token`** | Running elsewhere (Node, tests) | The client keeps the token of the signup or login in memory and sends `Authorization: Bearer <token>`. |

To force a mode, pass `createClient({ auth: 'cookie' | 'token' })`. In token mode, a saved token can be reused with `createClient({ token })`, or read and changed with `client.token` (realtime follows). It is the `set-auth-token` header of the login's answer, which the client reads for you: the one in Better Auth's results (`session.token`, `listSessions()`) names a session, it doesn't open it.

**`client.onLoggedOut`** says that the user's session ended elsewhere, at the next call: show the login. In cookie mode, the client has to know there was a user: they logged in on this page, or your app asked Better Auth's client for the session (`getSession()`, `useSession()`), as most do when they open. A visitor's 401 calls nothing.

A backend in [external mode](../auth/external-auth.md#the-client) (accounts on a login server such as Keycloak) takes a third mode, **`external`**: `client.external.login()` goes to the login server and back, and the client sends its access token as a Bearer token, refreshed before it expires. `client.authConfig()` (`GET /api/auth/config`) tells which mode the backend is in.

## Typed functions

Pass a map of the project's exposed SQL functions, and `rpc` checks names, arguments and results at compile time:

```ts
interface DemoFunctions {
  hello: { args: { name?: string }; returns: string };
  create_project: { args: { project_name: string }; returns: ProjectRow };
  list_my_projects: { args: {}; returns: ProjectRow[]; method: 'GET' | 'QUERY' | 'POST' }; // no method: POST
}

const client = createClient<DemoFunctions>({ values }); // values: see below
const projects = await client.rpc('list_my_projects'); // ProjectRow[]
client.rpc('create_project'); // ✗ compile error: project_name is required
client.rpc('create_project', { project_name: 'A' }, { method: 'GET' }); // ✗ it answers POST only
```

In a Unobase project the map is **generated from the database**, with the row types and a `values` map: `unobase types` writes the project's `types.ts`, shared with the backend, and CI checks it is up to date (see [types.md](../database/types.md)). Outside a project, write it by hand, with `values: { functions: {}, endpoints: {} }`.

**Dates, `bigint`, `numeric`:** a typed client is given the generated `values` map (without it, `createClient<DemoFunctions>()` doesn't compile), and the results are what the types say: dates and times are Temporal values, `bigint` a `number` (an error past 2^53), `numeric` its exact text.

```ts
import { type DemoFunctions, values } from './types';
const client = createClient<DemoFunctions>({ values });
const [project] = await client.rpc('list_my_projects'); // project.created_at: Temporal.Instant
```

An untyped client (`createClient()`) has no map: its results are what JSON gives (ISO strings, numbers). The client's own results are read so in any client: a file's `createdAt` is a `Temporal.Instant`. Temporal's types come with the client, and need **TypeScript 6.0 or later**, as the generated file does.

**Sent:** a Temporal value in the arguments or a body goes as the text PostgreSQL reads, as core's pool sends it: years before 1 as BC (`0044-03-15 BC`), a negative duration signed by part (`PT-2H`; PostgreSQL refuses `-PT2H`), a `ZonedDateTime` with its offset.

**Browsers without Temporal** (Safari before 27.3, so every browser on iOS until then): load a polyfill first, in `main.ts`, before the app's code. The examples' frontends use `temporal-polyfill`, which installs itself only where Temporal is missing:

```ts
// main.ts
import 'temporal-polyfill/global';
import { bootstrapApplication } from '@angular/platform-browser';
```

Without one, reading a result that holds a date fails there, saying so: `Unobase client: this browser has no Temporal… load a polyfill first`. `bigint` and `numeric` need none. CI runs the demo's browser tests in WebKit too, and one test without Temporal, with the polyfill.

## Typed custom endpoints

A second map types `get`, `post`, `put`, `patch` and `delete` for the project's own endpoints. It is generated from the backend's spec (`backend/openapi.yaml`, see [openapi.md](../database/openapi.md#custom-endpoints-the-projects-own-spec)) by the same `types` command:

```ts
const client = createClient<DemoFunctions, DemoEndpoints>({ values });
const stats = await client.get('/api/project-stats'); // ProjectStats
const project = await client.get(`/api/projects/${id}`); // ProjectSummary: path parameters accept any string
client.post('/api/notes', { text: 1 }); // ✗ compile error, when the spec says text is a string
```

- A path in the map gets its body and result types, those of the closest one (`/api/projects/latest` before `/api/projects/{id}`); the untyped form (`get<T>(path)`) refuses it, so a wrong type can't slip through.
- A path that isn't in the map works as before: `client.get<{ status: string }>('/api/health')`.
- Without the second type argument, every path is untyped.

## Realtime

`client.realtime` receives the events published from SQL, as they happen, over one Server-Sent Events stream (see [realtime.md](../features/realtime.md)):

```ts
const stop = client.realtime.on('user', 'project_created', ({ payload }) => reload());
client.realtime.onResync(() => reloadEverything()); // events may be missing: reload
```

It reconnects and resumes by itself, closes on logout and reopens on login.

Live channels (WebSocket) carry messages that only matter now, to whoever is in the channel:

```ts
const lobby = client.realtime.channel('room:lobby');
lobby.on('message', ({ payload, from }) => show(payload, from));
lobby.broadcast('message', { text: 'Hello' });

// Presence: who is here, with a small state each.
lobby.track({ name: 'Ada' });
lobby.onPresence((members) => showOnline(members.map((m) => m.state)));
```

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

- **`client` Playwright project** (`projects/demo/e2e/tests/client`): runs in Node in token mode. It covers auth, typed and untyped RPC, errors, cancelled calls, custom endpoints and storage (text and binary files), and cookie mode's session that ended elsewhere.
- **`ui` Playwright project**: covers cookie mode, because the demo frontend uses the client in the browser. The React example's (`projects/react/e2e/tests/client.spec.ts`): `config.json` from any page, and a web worker.
- **CI typecheck:** `nx run-many -t typecheck` also checks the `@ts-expect-error` lines, which prove that wrong function names and arguments fail to compile.
