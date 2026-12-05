# Deployment

> Status: the **frontend** is decided and built: one build for every environment, served by any static host, with the API on the same origin or its own. The backend and the database (where they run, migrations before a deploy, HTTPS) are still to be discussed.

See also: [configuration.md](configuration.md) · [client.md](client.md) · [authentication.md](authentication.md) · [realtime.md](realtime.md)

## The frontend

The frontend is static files (`nx build demo-frontend` → `dist/projects/demo/frontend/browser`). Docker is one way to serve them, not a requirement: upload them to a CDN or a static host by hand, or from a GitHub Actions workflow.

**One build for every environment.** The build doesn't contain the backend's URL. The app reads it at startup from **`config.json`**, next to `index.html`:

```json
{ "backendUrl": "https://api.example.com", "storageUrl": "https://files.example.com" }
```

- `backendUrl` empty (`""`, the default in `public/config.json`): the backend is on the page's own origin.
- `storageUrl`: where browsers read public files, such as profile pictures, without the backend: the public bucket or a CDN ([storage.md](storage.md#example-a-profile-picture)). Empty: from the backend.
- Each deployment writes its own file, so staging and production use the same build:

| How it's deployed | Who writes `config.json` |
|---|---|
| CDN or static host from GitHub Actions | A step after the build: `echo '{ "backendUrl": "https://api.example.com" }' > dist/.../config.json` |
| By hand | Edit the file after copying the build |
| The demo's Docker image (nginx) | The container when it starts, from `UB_BACKEND_URL` and `UB_STORAGE_URL` (`frontend/write-config.sh`) |

- **Not cached:** serve `config.json` with `Cache-Control: no-store` (the demo's nginx does), so a change applies on the next page load.
- **In the app:** `loadConfig()` from `@unobase/client` reads it before the app starts (`projects/demo/frontend/src/main.ts`), then `createClient({ baseUrl: backendUrl, storageUrl })`. A missing file means the defaults. See [client.md](client.md#runtime-configuration-configjson).

## Where the API is: two ways

### A. Same origin, through the host (recommended)

The host serves the frontend and forwards the API paths to the backend: `https://app.example.com/rpc/...`. This is what nginx does in the demo's Docker image, and what the Angular dev server does locally.

- `backendUrl` stays empty, and the backend needs no CORS.
- The session cookie works as is (`SameSite=Strict`).
- Paths to forward: `/auth`, `/rpc`, `/storage`, `/realtime` (WebSocket upgrade for `/realtime/socket`; no buffering for the SSE stream `/realtime/events`), and the project's own prefixes (`/custom` in the demo). In dev mode also `/openapi.json` and `/docs`.

Most hosts can do it, for example:

| Host | How |
|---|---|
| Netlify | `_redirects`: `/rpc/*  https://api.example.com/rpc/:splat  200` (one line per path) |
| Vercel | `vercel.json`: `"rewrites": [{ "source": "/rpc/:path*", "destination": "https://api.example.com/rpc/:path*" }]` |
| CloudFront | A behavior per path (`/rpc/*`, …) with the backend as origin, caching disabled, all headers, cookies and query strings forwarded |
| Cloudflare | A Worker or Origin Rules sending these paths to the backend |
| Your own nginx or Caddy | `projects/demo/frontend/nginx.conf` |

Check that the host forwards cookies, doesn't cache API answers, and supports WebSockets for live channels (otherwise they stay unavailable, while SSE events still work).

### B. The API on its own origin

The frontend calls the backend directly: `https://app.example.com` → `https://api.example.com`.

- **Frontend:** `config.json` gives the backend's URL.
- **Backend:** `UB_CORS_ORIGINS` lists the frontends allowed to call it with the session cookie, comma-separated: `UB_CORS_ORIGINS=https://app.example.com`. Each entry is an origin exactly as browsers send it (`scheme://host[:port]`, no path, no trailing slash); anything else stops the backend at startup. Empty (the default): no CORS.
- **Same site required for the cookie:** the session cookie is `SameSite=Strict`, so browsers send it only when the frontend and the API are on the **same site**: subdomains of one domain (`app.example.com` and `api.example.com`), or `localhost` with different ports. Fully different domains (`my-app.netlify.app` → `my-api.fly.dev`) can't use the cookie: use token mode there (`createClient({ auth: 'token' })`), where JavaScript holds the token.
- **Live channels:** the backend accepts the session cookie on `/realtime/socket` from its own origin and from the origins of `UB_CORS_ORIGINS`, and from no other site.

What the backend answers, the same in Java (`CorsFilter.java`) and Node (`cors.ts`):

| Request | Answer |
|---|---|
| From an allowed origin | `Access-Control-Allow-Origin: <origin>` and `Access-Control-Allow-Credentials: true`, on every response, errors included |
| Preflight (`OPTIONS` with `Access-Control-Request-Method`) from an allowed origin | `204`, with `Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE`, `Access-Control-Allow-Headers: Accept, Authorization, Content-Type, Last-Event-ID`, `Access-Control-Max-Age: 3600`. Answered before the login check. |
| Preflight from another origin | `403` `{"error":"forbidden","message":"Origin not allowed"}` |
| Anything else (same origin, other origins, no `Origin`) | Unchanged, without CORS headers: the browser blocks other origins from reading the answer |

Spring's own CORS support isn't used: it refuses any request from an origin it doesn't allow, which would differ from the Node backend, and can refuse same-origin requests behind a proxy that changes the `Host` header.

## Tests

- **Unit:** `framework/backend-node/test/cors.test.ts` and `CorsFilterTest.java`, with the same cases, including the startup check of `UB_CORS_ORIGINS`.
- **E2E (CI):** every job allows the frontend's origin (`UB_CORS_ORIGINS=http://localhost:10100`) and runs `tests/api/cors.spec.ts`. The two **S3 jobs run the frontend on its own origin** (`UB_BACKEND_URL=http://localhost:10101`): the browser tests, including realtime events, live channels and presence, call the backend directly with CORS and the session cookie, and `tests/ui/demo.spec.ts` checks the app calls the configured backend. They also read public files straight from RustFS (`UB_STORAGE_URL=http://localhost:10103/demo-public`): the profile picture test checks the image loads from there. The other two jobs keep the same origin, through nginx, and read public files from the backend.
