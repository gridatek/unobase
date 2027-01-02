# Guide: the frontend on Cloudflare

> A guide, not a framework feature: Unobase doesn't deploy ([deployment.md](README.md#guides)). The frontend's static files go to Cloudflare as a Worker with static assets, which forwards `/api` to the backend: one address for both.

See also: [deployment.md](README.md#the-frontend) · [backend-oracle-cloud.md](backend-oracle-cloud.md) · [hosted-postgres.md](hosted-postgres.md) · [client.md](../get-started/client.md)

```text
browser ──> https://app.example.com        the Worker: the frontend's files
            https://app.example.com/api ──> the Worker ──> https://api.example.com, the backend (its tunnel)
```

The browser knows one address, as with the dev server on your machine: the session cookie works as it is, without CORS ([deployment.md](README.md#a-same-origin-through-the-host-recommended)). The frontend and the backend have the same `url`, `https://app.example.com`.

## 1. The Worker

In the frontend's folder (`frontend/` in [frontend and backend apart](../get-started/frontend-and-backend-apart.md)), Wrangler, Cloudflare's command, as a dev dependency:

```bash
cd frontend
npm install -D wrangler
```

```jsonc
// frontend/wrangler.jsonc
{
  "name": "myapp",
  "main": "worker.js",
  "compatibility_date": "2026-12-01",
  "assets": {
    // The build's output: the folder with index.html (Vite: dist; Angular: dist/<project>/browser).
    "directory": "./dist",
    // Any path that isn't a file gets index.html: the app's own routes, and links in emails (/reset-password, …).
    "not_found_handling": "single-page-application",
    // The backend's, before looking for a file.
    "run_worker_first": ["/api/*"]
  },
  "vars": { "BACKEND": "https://api.example.com" },
  "routes": [{ "pattern": "app.example.com", "custom_domain": true }],
  "workers_dev": false   // not on <name>.<account>.workers.dev too: the backend refuses logins from an address it doesn't know
}
```

```js
// frontend/worker.js
export default {
  /** /api only (run_worker_first): the same request, sent to the backend; its answer as it comes, WebSockets too. */
  fetch(request, env) {
    const { pathname, search } = new URL(request.url);
    return fetch(new Request(env.BACKEND + pathname + search, request));
  },
};
```

- **The browser's address** still reaches the backend, for the limits per address: Cloudflare keeps it in `cf-connecting-ip` when a Worker calls [an address of the same domain](https://developers.cloudflare.com/fundamentals/reference/http-headers/#cf-connecting-ip-in-worker-subrequests). With the backend on another domain, that header has Cloudflare's own address, the same for all your users.
- **Requests:** each call to `/api` counts in Cloudflare's Workers plan (check its free allowance); the frontend's files don't.

## 2. `config.json`

The app reads the backend's address at startup from `config.json` ([deployment.md](README.md#the-frontend)), in `frontend/public` (its app's `config-dir`, written on that page). The deploy job writes production's there with `npx unobase frontend-config --env production`, then builds: the build has it with the rest of `public/`.

So that a change applies on the next page load, a `_headers` file, copied into the build with the rest of `public/`, turns caching off for it:

```text
# frontend/public/_headers
/config.json
  Cache-Control: no-store
```

## 3. Deploy from GitHub Actions

The last job of `.github/workflows/deploy.yml`, after the backend's ([backend-oracle-cloud.md](backend-oracle-cloud.md#5-build-and-deploy-from-github-actions)), so that a new frontend never calls an old API. Add to the `production` environment:

| Secret | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | An API token made from the template "Edit Cloudflare Workers" |
| `CLOUDFLARE_ACCOUNT_ID` | The account's id (on the dashboard's overview) |

```yaml
# .github/workflows/deploy.yml, its last job
  frontend:
    needs: backend
    runs-on: ubuntu-latest
    environment: production
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 26
      - run: npm ci   # the unobase command
      - name: This environment's config.json, from unobase.yaml (the backend's url, storage.public-url)
        working-directory: unobase
        run: npx unobase frontend-config --env production
      - name: The frontend's build
        working-directory: frontend
        run: |
          npm ci
          npm run build
      - name: Deploy it, with worker.js
        working-directory: frontend
        run: npx wrangler deploy
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
```

- `storageUrl` comes from `storage.public-url` and is used by `client.storage.publicUrl(path)`. To change where profile pictures and product images load from, update [`storage.public-url`](storage-r2.md#4-the-settings) and regenerate the backend configuration. The frontend displays the URLs the API returns.
- **Staging**: the same job with `--env staging`, and another Worker (an `env` section in `wrangler.jsonc`, with its own `BACKEND` and route).
- **In a monorepo** with one `package.json`, the build and Wrangler run from its root (`npx nx build shop-frontend`, `npx wrangler deploy --config <its folder>/wrangler.jsonc`). When Nx's build writes `config.json` first, this machine's, write production's after it, in the build ([client.md](../get-started/client.md#runtime-configuration-configjson)).

## 4. Check

Open `https://app.example.com` and log in. In the browser's developer tools, every call goes to `https://app.example.com/api/…`.

- **Without a Worker's code**, the frontend can call `https://api.example.com` directly: [the API on its own origin](README.md#b-the-api-on-its-own-origin), with `url: https://api.example.com` for the backend.
