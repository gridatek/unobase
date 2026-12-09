# Guide: the backend on an Oracle Cloud VM

> **No images for now (2026-12-08).** The framework and the examples have no Dockerfiles at the moment: only the services (PostgreSQL, RustFS, Mailpit) run in Docker, and the apps run on the machine ([development-and-testing.md](../contributing/development-and-testing.md)). What this page says about images is to be redone; it stays as the plan.

> A guide, not a framework feature: Unobase doesn't deploy ([deployment.md](README.md#guides)). One VM on Oracle Cloud's free tier runs the backend's Docker image; a Cloudflare Tunnel gives it HTTPS without opening a port.

See also: [hosted-postgres.md](hosted-postgres.md) · [frontend-cloudflare.md](frontend-cloudflare.md) · [configuration.md](../get-started/configuration.md) · [backend.md](../get-started/backend.md)

```text
GitHub Actions ── build the image (Arm) ──> ghcr.io
               └─ ssh: pull, restart ──> Oracle Cloud VM: backend + cloudflared
browser ──> https://api.example.com ──> Cloudflare ──tunnel──> backend:3000 ──> hosted PostgreSQL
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

Through Cloudflare:

- **Live channels and events work:** WebSockets pass through the tunnel, and both channels send something every 25 seconds, under Cloudflare's 100-second idle limit ([realtime.md](../features/realtime.md)).
- **Uploads:** Cloudflare refuses request bodies over 100 MB on its Free plan: keep `storage.max-file-size-mb` at 100 or less ([storage.md](../features/storage.md#limits)).

**Without Cloudflare:** Caddy in front of the backend gets a certificate by itself. Then open ports 80 and 443 twice: in the VCN's security list, and on the VM, whose Ubuntu image blocks them with iptables.

## 3. The files on the VM

`/opt/myapp/compose.yaml`:

```yaml
services:
  backend:
    image: ghcr.io/<owner>/<repository>-backend:latest
    restart: unless-stopped
    env_file: backend.env
    volumes:
      - storage:/data/storage   # files on the VM's disk, only with storage.type: local and storage.local.path: /data/storage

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

The backend's settings are the app's, in `unobase/unobase.yaml` ([configuration.md](../get-started/configuration.md)), committed; the workflow writes them into the backend's `config.yaml` (`unobase backend-config --env production`, [step 4](#4-build-and-deploy-from-github-actions)), part of the image. What this server provides comes as `${NAME}`:

```yaml
# unobase/unobase.yaml
frontend:
  url: https://app.example.com
backend:
  url: https://api.example.com   # another origin: the backend allows frontend.url's (CORS) by itself
auth:
  secret: ${MYAPP_AUTH_SECRET}           # openssl rand -base64 32; changing it logs everyone out

# The database (hosted-postgres.md): the backend's own account, never the owner.
db:
  host: ep-example-123456.eu-central-1.aws.neon.tech
  name: myapp
  app-user: myapp_app
  app-password: ${MYAPP_DB_APP_PASSWORD}
  migration-user: myapp_owner
  migration-password: ${MYAPP_DB_MIGRATION_PASSWORD}   # the migrate job's, never the backend's
  ssl: verify-full

# Files on Cloudflare R2 (storage-r2.md). Or type: local with local.path: /data/storage, the volume above, backed up by you
# (absolute: a relative path would count from where the image puts backend/).
storage:
  type: s3
  s3:
    endpoint: https://<account id>.r2.cloudflarestorage.com
    region: auto
    bucket: myapp
    public-bucket: myapp-public
    access-key: ${MYAPP_S3_ACCESS_KEY}
    secret-key: ${MYAPP_S3_SECRET_KEY}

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

`/opt/myapp/backend.env`: the environment, and the secrets the file names (`unobase config --env production` lists them):

```bash
UB_ENV=production
MYAPP_AUTH_SECRET=...
MYAPP_DB_APP_PASSWORD=...
MYAPP_S3_ACCESS_KEY=...
MYAPP_S3_SECRET_KEY=...
MYAPP_SMTP_USERNAME=...
MYAPP_SMTP_PASSWORD=...
```

- **Same site:** `app.example.com` and `api.example.com` are subdomains of one domain, so the session cookie works across them ([deployment.md](README.md#b-the-api-on-its-own-origin)).
- **R2:** an API token with read and write rights on both buckets; the public bucket gets a custom domain such as `files.example.com`, the frontend's `storageUrl` ([storage-r2.md](storage-r2.md)).
- **Email:** Oracle Cloud blocks outgoing port 25; providers take 587 (`starttls`) or 465 (`tls`). Setting up the provider and the sending domain: [email-provider.md](email-provider.md).
- **Dev mode is off** in the image (`UB_DEV_MODE=false`): no API docs, secure cookie, no internals in errors. To debug, `UB_DEV_MODE=true` works for a while: the backend warns at startup that the error details and the API docs are public, and the admin still needs a login (behind Caddy, every request comes from this machine). Turn it off when you are done.
- Keep both files readable only by you: `chmod 600 /opt/myapp/.env /opt/myapp/backend.env`.

**The image is private** on GitHub's registry by default: log the VM in once with a token that can read packages (a classic personal access token with `read:packages`):

```bash
echo <token> | docker login ghcr.io -u <github user> --password-stdin
```

## 4. Build and deploy from GitHub Actions

The second job of `.github/workflows/deploy.yml`, after the database's migrate job ([hosted-postgres.md](hosted-postgres.md#2-migrate-from-github-actions)). Add these secrets to the `production` environment:

| Secret | Value |
|---|---|
| `VM_HOST` | The VM's public IP address |
| `VM_SSH_KEY` | The private key `deploy` made in step 1 |
| `VM_KNOWN_HOSTS` | `ssh-keyscan <VM's IP>`, run once from your machine |

```yaml
  backend:
    needs: migrate
    runs-on: ubuntu-24.04-arm   # the VM is Arm: build the image natively
    environment: production
    permissions:
      contents: read
      packages: write
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 26
      # The settings the backend reads (backend/config.yaml), production's, ${…} kept: no secret in the image.
      - name: Write the backend's config.yaml
        run: |
          npm ci
          cd unobase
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
            'cd /opt/myapp && docker compose pull backend && docker compose up -d --wait backend'
```

- **The Dockerfile** is the backend's own (`backend/Dockerfile`), built from the project's folder; it copies `backend/` with the `config.yaml` the step before wrote (don't list it in `.dockerignore`). Inside a monorepo like this one, build from the repository's root with `-f projects/<name>/backend/Dockerfile`.
- **`--wait`** waits for the image's health check (`/actuator/health`): a backend that refuses to start, for example because a secret its `config.yaml` names isn't set, fails the job.
- **A few seconds without a backend** while the container restarts: clients reconnect by themselves, and realtime events resume where they stopped ([realtime.md](../features/realtime.md)).
- **Going back:** every image is also tagged with its commit. On the VM, set `image: …-backend:<commit>` and run `docker compose up -d backend`, as long as the database's migrations stay compatible with it.

## 5. Check

```bash
curl https://api.example.com/actuator/health     # {"status":"UP"}
ssh ubuntu@<VM> 'cd /opt/myapp && docker compose logs --tail 50 backend'
```

The log at startup names the environment, the database's state (`database is up to date`), the storage and the email settings, and lists every warning.
