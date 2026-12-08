# Guide: files on Cloudflare R2

> **No images for now (2026-12-08).** The framework and the examples have no Dockerfiles at the moment: only the services (PostgreSQL, RustFS, Mailpit) run in Docker, and the apps run on the machine ([development-and-testing.md](../development-and-testing.md)). What this page says about images is to be redone; it stays as the plan.

> A deployment guide ([deployment.md](../deployment.md#guides)): one way, not the only one. Any S3-compatible storage works the same (AWS S3, Backblaze B2, a RustFS of your own); the settings are in [storage.md](../storage.md).

Uploaded files (profile pictures, product photos, documents) need a home that outlives the server. Local disk (`storage.type: local`) works on one server with a volume you back up yourself, but it is lost if the VM goes, and it can't be shared between two backends. In production, use **S3-compatible storage**.

This guide uses **Cloudflare R2**: a free tier of about 10 GB, and no charge for downloads (check current pricing). The domain is on Cloudflare too, as in the other guides.

## Two buckets

| Bucket | Holds | Read by |
|---|---|---|
| `myapp` (private) | Private files: only the user who uploaded one can download it, through the backend | The backend only |
| `myapp-public` | Public files (`public=true` at upload): what pages show to everyone | Anyone, straight from `https://files.example.com`, without the backend |

R2 makes a whole bucket public or not, never a folder: hence two buckets. Writes always go through the backend, which checks the login and the limits ([storage.md](../storage.md#limits)).

## 1. The buckets

In the Cloudflare dashboard, **R2 Object Storage → Create bucket**: `myapp`, then `myapp-public`. The default location is fine.

The backend doesn't create buckets in production (`storage.s3.create-bucket` is off by default: that is for development and CI), so its key needs no right to.

## 2. The public bucket's domain

On `myapp-public`: **Settings → Public access → Custom Domains → Connect domain**, and enter `files.example.com`. Cloudflare adds the DNS record and the certificate.

- **Not the `r2.dev` address** in production: it is rate-limited and meant for testing.
- **Only the public bucket** gets a domain. `myapp` stays private: no public access at all.
- Files are cached by Cloudflare under that domain: a deleted or replaced file may still be served for a while. Apps upload a new file rather than overwrite one ([storage.md](../storage.md#example-a-profile-picture)), so this rarely matters.

## 3. A key for the backend

**R2 Object Storage → Manage API tokens → Create API token**:

- Permission: **Object Read & Write**.
- Apply to **specific buckets only**: `myapp` and `myapp-public`.

Cloudflare shows the **Access Key ID**, the **Secret Access Key** (once) and the **S3 endpoint**, `https://<account id>.r2.cloudflarestorage.com`.

## 4. The settings

The environment's, in `unobase/unobase.yaml`, its keys from the deployment ([backend-oracle-cloud.md](backend-oracle-cloud.md#3-the-files-on-the-vm), `backend.env`):

```yaml
  production:
    storage:
      type: s3
      s3:
        endpoint: https://<account id>.r2.cloudflarestorage.com
        region: auto
        bucket: myapp
        public-bucket: myapp-public            # the default: <bucket>-public
        access-key: ${MYAPP_S3_ACCESS_KEY}
        secret-key: ${MYAPP_S3_SECRET_KEY}
      # Optional limits (storage.md#limits)
      max-file-size-mb: 10
      allowed-types: [image/*, application/pdf]
```

The frontend's `config.json` ([frontend-cloudflare.md](frontend-cloudflare.md)): `storageUrl` is the public bucket's domain, where `client.storage.publicUrl(path)` points.

```json
{ "backendUrl": "https://api.example.com", "storageUrl": "https://files.example.com" }
```

- The key is a secret, like the database password: in the server's `.env` file (readable only by you), or in GitHub's secrets. Never in the repository.
- Without `storageUrl`, public files are read through the backend (`/storage/public/<path>`): it works, just not as cheaply.
- The database keeps each file's id and path, never its URL: moving to another domain or adding a CDN later changes `storageUrl` only.

## 5. Check

1. Restart the backend. Its log at startup names both buckets:

   ```text
   Unobase: storage = s3 (bucket 'myapp' at https://<account id>.r2.cloudflarestorage.com), public files: s3 (bucket 'myapp-public' at …)
   ```

2. Log in to the app and upload a public file (a profile picture): it shows on the page, from `https://files.example.com/<path>`.
3. In the dashboard, the file is in `myapp-public`. A private upload lands in `myapp`, and `https://files.example.com/<its path>` answers 404.

## When it goes wrong

| What you see | Why, usually | What to do |
|---|---|---|
| Uploads fail; the backend's log says `S3 … failed: 403` with `SignatureDoesNotMatch` or `InvalidAccessKeyId` | Wrong key or secret | A new API token; both values from it |
| `S3 … failed: 403` with `AccessDenied` | The token doesn't cover that bucket, or is read-only | Object Read & Write, on both buckets |
| `S3 … failed: 404` with `NoSuchBucket` | A bucket name doesn't match, or `storage.s3.public-bucket` is unset and `<bucket>-public` doesn't exist | The names in the settings, as in the dashboard |
| Public files don't show; `files.example.com` answers 404 for every file | The custom domain is on the wrong bucket, or `storageUrl` points elsewhere | The domain on `myapp-public`; `storageUrl` without a trailing slash |
| An upload is refused with `413` or `415` | `storage.max-file-size-mb` or `storage.allowed-types` | Raise the limit, or allow the type ([storage.md](../storage.md#limits)) |
| The log says `storage = local disk` | `storage.type` isn't set for the environment the backend runs | Check the container gets `UB_ENV=production` (`backend.env`), and that environment's `storage` block |

## What Unobase doesn't do

- **Backups:** R2 keeps your files, but a file deleted through the app is gone. For files that matter, copy the buckets elsewhere on a schedule (e.g. `rclone sync` to another provider).
- **Image resizing or thumbnails:** files are stored as uploaded. Resize in the browser before uploading, or put an image service in front of the public bucket.
- **Moving files from local disk to R2:** switching `storage.type` doesn't copy existing files. Copy them first, keeping their names: the storage folder's files to `myapp`, its `public` folder's to `myapp-public`. Then switch.
