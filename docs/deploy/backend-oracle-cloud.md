# Guide: the backend on an Oracle Cloud VM

> A guide, not a framework feature: Unobase doesn't deploy ([deployment.md](README.md#guides)). One VM on Oracle Cloud's free tier runs the backend's Docker image; a Cloudflare Tunnel gives it HTTPS without opening a port.

See also: [hosted-postgres.md](hosted-postgres.md) · [frontend-cloudflare.md](frontend-cloudflare.md) · [configuration.md](../get-started/configuration.md) · [backend.md](../get-started/backend.md)

```text
GitHub Actions ── build the image (Arm) ──> ghcr.io
               └─ ssh: pull, restart ──> Oracle Cloud VM: backend + cloudflared
browser ──> https://app.example.com/api ──> Cloudflare ──tunnel (api.example.com)──> backend:3000 ──> hosted PostgreSQL
```

## 1. The VM

1. In the Oracle Cloud console, create an instance (Compute → Instances):
   - **Shape:** `VM.Standard.A1.Flex` (Ampere, Arm), marked Always Free. 1 OCPU and 6 GB are plenty for one backend. Oracle lowered the free Ampere allowance in 2026: check your tenancy's current limits.
   - **Image:** Ubuntu 24.04.
   - **Region:** the database's, or the nearest one ([hosted-postgres.md](hosted-postgres.md#1-create-the-database)).
   - **SSH key:** your public key, and a second key made for GitHub Actions (`ssh-keygen -t ed25519 -f deploy -N ""`): add `deploy.pub` to `~/.ssh/authorized_keys` on the VM afterwards.
2. **No port to open** besides SSH (open by default): the tunnel connects out to Cloudflare.
3. Install Docker:

   ```bash
   curl -fsSL https://get.docker.com | sh
   sudo usermod -aG docker ubuntu   # then log in again
   sudo mkdir -p /opt/myapp && sudo chown ubuntu: /opt/myapp
   ```

## 2. HTTPS with a Cloudflare Tunnel

The domain is on Cloudflare (the frontend is too: [frontend-cloudflare.md](frontend-cloudflare.md)).

1. In the Cloudflare dashboard, create a tunnel (Zero Trust → Networks → Tunnels, type cloudflared) and copy its **token**.
2. Give it a public hostname: `api.example.com` → service `http://backend:3000` (the backend's container, in the same Compose file below).

Your users never see `api.example.com`: the browser calls `https://app.example.com/api`, which Cloudflare passes on to it ([frontend-cloudflare.md](frontend-cloudflare.md)). One address for the pages and the API: the session cookie works as it is, without CORS ([deployment.md](README.md#a-same-origin-through-the-host-recommended)).

Through Cloudflare:

- **Realtime works:** WebSockets pass through the tunnel, and the app sends something every 25 seconds, under Cloudflare's 100-second idle limit ([realtime.md](../features/realtime.md)).
- **Uploads:** Cloudflare refuses request bodies over 100 MB on its Free plan. `client.storage.upload()` stays under it, whatever the file's size: it sends [parts of 8 MB](../features/storage.md#large-files).

**Without Cloudflare:** Caddy in front of the backend gets a certificate by itself. Then open ports 80 and 443 twice: in the VCN's security list, and on the VM, whose Ubuntu image blocks them with iptables.

## 3. The image

`backend/Dockerfile`, for the project of [frontend and backend apart](../get-started/frontend-and-backend-apart.md) (one `package.json` at its root, `backend/src/main.ts`):

```dockerfile
# backend/Dockerfile
FROM node:26-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY backend backend
# With storage.type: local, the files' folder (storage.local.path), the backend's own: a volume keeps it (compose.yaml).
RUN mkdir -p unobase/data/storage && chown -R node: unobase
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --start-interval=1s \
  CMD ["node", "-e", "fetch(`http://localhost:${process.env.PORT || 3000}/api/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "backend/src/main.ts"]
```

```text
# .dockerignore
.git
**/node_modules
**/.env
frontend
```

- **The health check** is what the deploy waits for ([step 5](#5-build-and-deploy-from-github-actions)): without one, Docker says a backend that stops at once is fine. It answers within 3 seconds, a 503 when the database doesn't answer.
- **Not as root:** the backend runs as `node`, so its files' folder must be that account's. A folder it can't write in stops it at startup, not at the first upload.
- **Stopping:** Docker sends `SIGTERM`, and Node ignores it unless your code handles it: the last lines of that `main.ts` do ([backend.md](../get-started/backend.md#stopping)). Without them each deploy waits, then cuts the requests in progress.
- **Inside a monorepo**, build from its root, with `-f projects/<name>/backend/Dockerfile` and the paths from there.

## 4. The files on the VM

```yaml
# /opt/myapp/compose.yaml
services:
  backend:
    image: ghcr.io/<owner>/<repository>-backend:latest
    restart: unless-stopped
    stop_grace_period: 40s   # the requests in progress end first: a SQL function has 30 seconds (function-timeout-seconds)
    env_file: backend.env
    volumes:
      - storage:/app/unobase/data/storage   # files on the VM's disk, only with storage.type: local

  tunnel:
    image: cloudflare/cloudflared:latest
    restart: unless-stopped
    command: tunnel --no-autoupdate run
    environment:
      TUNNEL_TOKEN: ${TUNNEL_TOKEN}   # from /opt/myapp/.env
    depends_on: [backend]

volumes:
  storage:
```

`/opt/myapp/.env`: only `TUNNEL_TOKEN=<the tunnel's token>`.

The backend's settings are the app's, in `unobase/unobase.yaml` ([configuration.md](../get-started/configuration.md)), committed; the workflow writes them into the backend's `config.yaml` (`unobase backend-config --env production`, [step 5](#5-build-and-deploy-from-github-actions)), part of the image. What this server provides comes as `${NAME}`:

```yaml
# unobase/unobase.yaml
apps:
  web:
    url: https://app.example.com
  api:
    url: https://app.example.com   # the frontend's: Cloudflare forwards /api
    client-address-header: cf-connecting-ip   # the browser's address, through the tunnel: else all your users share one limit
auth:
  secret: ${MYAPP_AUTH_SECRET}           # openssl rand -base64 32; changing it logs everyone out

# The database: db, in hosted-postgres.md.

# Files on Cloudflare R2 (storage-r2.md). Or type: local, as unobase init writes it: the volume above, backed up by you.
storage:
  type: s3
  s3:
    endpoint: https://<account id>.r2.cloudflarestorage.com
    region: auto
    bucket: myapp
    public-bucket: myapp-public
    access-key: ${MYAPP_S3_ACCESS_KEY}
    secret-key: ${MYAPP_S3_SECRET_KEY}
    path-style: true

# Email (email-provider.md): a transactional provider over SMTP.
email:
  from: My App <no-reply@example.com>
  smtp:
    host: smtp-relay.brevo.com
    port: 587
    security: starttls
    username: ${MYAPP_SMTP_USERNAME}
    password: ${MYAPP_SMTP_PASSWORD}
```

The environment, and the secrets the file names (`unobase config --env production` lists them, after "Its backend starts with"). Here in a file Compose reads; [any other way](../get-started/configuration.md#variables-name) works too:

```bash
# /opt/myapp/backend.env
UB_ENV=production
MYAPP_AUTH_SECRET=...
MYAPP_DB_APP_PASSWORD=...
MYAPP_S3_ACCESS_KEY=...
MYAPP_S3_SECRET_KEY=...
MYAPP_SMTP_USERNAME=...
MYAPP_SMTP_PASSWORD=...
```

- **`UB_ENV`** says where the backend runs. Not set, it is `local`, your machine: production's stricter rules are off, such as never writing an email's text to the log.
- **Not the owner's password** (`MYAPP_DB_MIGRATION_PASSWORD`): only the migrate job has it.
- Give the backend an R2 token with read and write permissions on both buckets. Connect a custom domain to the public bucket and set `storage.public-url` to its HTTPS URL, such as `https://files.example.com`. See the [R2 guide](storage-r2.md).
- **Email:** Oracle Cloud blocks outgoing port 25; providers take 587 (`starttls`) or 465 (`tls`). Setting up the provider and the sending domain: [email-provider.md](email-provider.md).
- **Dev mode is off** (`UB_DEV_MODE` isn't set): no API docs, secure cookie, no internals in errors. To debug, `UB_DEV_MODE=true` in `backend.env` works for a while: the backend warns at startup that the error details and the API docs are public. Turn it off when you are done.
- Keep both files readable only by you: `chmod 600 /opt/myapp/.env /opt/myapp/backend.env`.

**The image is private** on GitHub's registry by default: log the VM in once with a token that can read packages (a classic personal access token with `read:packages`):

```bash
echo <token> | docker login ghcr.io -u <github user> --password-stdin
```

## 5. Build and deploy from GitHub Actions

The second job of `.github/workflows/deploy.yml`, after the database's migrate job ([hosted-postgres.md](hosted-postgres.md#2-migrate-from-github-actions)). Add these secrets to the `production` environment:

| Secret | Value |
|---|---|
| `VM_HOST` | The VM's public IP address |
| `VM_SSH_KEY` | The private key `deploy` made in step 1 |
| `VM_KNOWN_HOSTS` | `ssh-keyscan <VM's IP>`, run once from your machine |

```yaml
# .github/workflows/deploy.yml, its second job
  backend:
    needs: migrate
    runs-on: ubuntu-24.04-arm   # the VM is Arm: build the image natively
    environment: production
    permissions:
      contents: read
      packages: write
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 26
      # What the backend reads: your emails and translations if you have some (content.yaml), and production's settings
      # (config.yaml), ${…} kept: no secret in the image.
      - name: Write the backend's content.yaml and config.yaml
        run: |
          npm ci
          cd unobase
          npx unobase build --env production
          npx unobase backend-config --env production
      - name: Build and push the image
        run: |
          echo "${{ secrets.GITHUB_TOKEN }}" | docker login ghcr.io -u "${{ github.actor }}" --password-stdin
          IMAGE="ghcr.io/${GITHUB_REPOSITORY,,}-backend"
          docker build -f backend/Dockerfile -t "$IMAGE:latest" -t "$IMAGE:$GITHUB_SHA" .
          docker push --all-tags "$IMAGE"
      - name: Restart the backend on the VM
        env:
          VM_HOST: ${{ secrets.VM_HOST }}
          VM_SSH_KEY: ${{ secrets.VM_SSH_KEY }}
          VM_KNOWN_HOSTS: ${{ secrets.VM_KNOWN_HOSTS }}
        run: |
          mkdir -p ~/.ssh
          echo "$VM_SSH_KEY" > ~/.ssh/deploy && chmod 600 ~/.ssh/deploy
          echo "$VM_KNOWN_HOSTS" > ~/.ssh/known_hosts
          ssh -i ~/.ssh/deploy "ubuntu@$VM_HOST" \
            'cd /opt/myapp && docker compose pull backend && docker compose up -d --wait --wait-timeout 90 backend \
              || { docker compose logs --tail 50 backend; exit 1; }'
```

- **`--wait`** waits for the image's health check: a backend that refuses to start, for example because a secret its settings name isn't set, fails the job, and its log says why. The version before it is stopped by then: go back to it (below), or correct and deploy again.
- **A few seconds without a backend** while the container restarts: apps reconnect by themselves, and get what was saved for their channels meanwhile ([realtime.md](../features/realtime.md)).
- **Going back:** every image is also tagged with its commit. On the VM, set `image: …-backend:<commit>` and run `docker compose up -d backend`, as long as the database's migrations stay compatible with it.

## 6. Check

```bash
curl https://app.example.com/api/health     # {"status":"UP"}; before the frontend is there: https://api.example.com/api/health
ssh ubuntu@<VM> 'cd /opt/myapp && docker compose logs --tail 50 backend'
```

The log at startup names the environment, the storage and the email settings, and lists every warning.
