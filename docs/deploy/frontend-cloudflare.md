# Guide: the frontend on Cloudflare

> A guide, not a framework feature: Unobase doesn't deploy ([deployment.md](README.md#guides)). The frontend's static files go to Cloudflare as a Worker with static assets, and call the API on its own subdomain.

See also: [deployment.md](README.md#the-frontend) · [backend-oracle-cloud.md](backend-oracle-cloud.md) · [hosted-postgres.md](hosted-postgres.md) · [client.md](../get-started/client.md)

The frontend is `https://app.example.com`, the backend `https://api.example.com` ([backend-oracle-cloud.md](backend-oracle-cloud.md)): two subdomains of one domain, so the session cookie works across them, with CORS on the backend (it allows `frontend.url`'s origin by itself, [deployment.md](README.md#b-the-api-on-its-own-origin)).

## 1. `wrangler.jsonc`

In the frontend's folder (Wrangler, Cloudflare's command, as a dev dependency: `npm install -D wrangler`):

```jsonc
{
  "name": "myapp",
  "compatibility_date": "2026-12-01",
  "assets": {
    // The build's output: the folder with index.html (Angular: dist/<project>/browser).
    "directory": "./dist/browser",
    // Any path that isn't a file gets index.html: the app's own routes, and links in emails (/reset-password, …).
    "not_found_handling": "single-page-application"
  },
  "routes": [{ "pattern": "app.example.com", "custom_domain": true }]
}
```

Static files only: no Worker code to write.

## 2. `config.json`

One build for every environment: the app reads the backend's URL at startup from `config.json` ([deployment.md](README.md#the-frontend)). The deploy job writes it after the build (step 3), with `npx unobase frontend-config --env production`, into the build: production's own `config-dir`, so the local `public/config.json` stays as it is:

```yaml
# unobase/unobase-production.yaml
frontend:
  config-dir: ../dist/browser   # the build, from the Unobase folder
```

So that a change applies on the next page load, a `_headers` file next to `index.html` (in Angular's `public/` folder, copied into the build) turns caching off for it:

```text
/config.json
  Cache-Control: no-store
```

## 3. Deploy from GitHub Actions

The last job of `.github/workflows/deploy.yml`, after the backend's ([backend-oracle-cloud.md](backend-oracle-cloud.md#4-build-and-deploy-from-github-actions)), so that a new frontend never calls an old API. Add to the `production` environment:

| Secret | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | An API token made from the template "Edit Cloudflare Workers" |
| `CLOUDFLARE_ACCOUNT_ID` | The account's id (on the dashboard's overview) |

```yaml
  frontend:
    needs: backend
    runs-on: ubuntu-latest
    environment: production
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 26
      - run: npm ci
      - run: npm run build   # the frontend's build
      - name: This environment's config.json, from unobase.yaml (backend.url, storage.public-url)
        run: npx unobase frontend-config --env production   # into dist/browser: production's frontend.config-dir
        working-directory: unobase
      - run: npx wrangler deploy
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
```

- **`storageUrl`**: `storage.public-url`, the public bucket's domain, where browsers read public files such as profile pictures ([storage.md](../features/storage.md#setting-up-the-public-bucket)). Leave it out to read them from the backend.
- **Staging**: the same build, another `config.json` (`--env staging`) and another Worker (`npx wrangler deploy --name myapp-staging`, or an `env` section in `wrangler.jsonc`).

## Use the custom domain

The Worker also answers on `myapp.<account>.workers.dev`. From there the API is on **another site**: browsers don't send it the session cookie, and the backend doesn't allow that origin. Use `app.example.com`, or switch the client to token mode (`createClient({ auth: 'token' })`, [client.md](../get-started/client.md)).

## The API on the same origin instead

To serve the API at `https://app.example.com/rpc/…`, a Worker in front of the static files forwards the API's paths (`/api/auth`, `/rpc`, `/storage`, `/realtime`, the project's own) to the backend ([deployment.md](README.md#a-same-origin-through-the-host-recommended)). No CORS then, but one more piece of code to keep: the two subdomains above need none.
