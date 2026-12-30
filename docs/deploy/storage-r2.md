# Guide: files on Cloudflare R2

> A deployment guide ([deployment.md](README.md#guides)): one way, not the only one. Any S3-compatible storage works the same (AWS S3, Backblaze B2, a RustFS of your own); the settings are in [storage.md](../features/storage.md).

Uploaded files (profile pictures, product photos, documents) need a home that outlives the server. Local disk (`storage.type: local`) works on one server with a volume you back up yourself, but it is lost if the VM goes, and it can't be shared between two backends. In production, use **S3-compatible storage**.

This guide uses **Cloudflare R2**: a free tier of about 10 GB, and no charge for downloads (check current pricing). The domain is on Cloudflare too, as in the other guides.

## Two buckets

| Bucket | Holds | Read by |
|---|---|---|
| `myapp` (private) | Private files: the user who uploaded one, and who its bucket's rule lets in, download it through the backend | The backend only |
| `myapp-public` | Public files (`public=true` at upload): what pages show to everyone | Anyone, straight from `https://files.example.com`, without the backend |

R2 makes a whole bucket public or not, never a folder: hence two buckets. Writes always go through the backend, which checks the login and the limits ([storage.md](../features/storage.md#limits)).

## 1. The buckets

In the Cloudflare dashboard, **R2 Object Storage → Create bucket**: `myapp`, then `myapp-public`. The default location is fine.

The backend doesn't create buckets in production (`storage.s3.create-bucket`, not written, is off: it is for development and CI), so its key needs no right to.

## 2. The public bucket's domain

On `myapp-public`: **Settings → Public access → Custom Domains → Connect domain**, and enter `files.example.com`. Cloudflare adds the DNS record and the certificate.

- **Not the `r2.dev` address** in production: it is rate-limited and meant for testing.
- **Only the public bucket** gets a domain. `myapp` stays private: no public access at all.
- Files are cached by Cloudflare under that domain: a deleted or replaced file may still be served for a while. Apps upload a new file rather than overwrite one ([storage.md](../features/storage.md#example-a-profile-picture)), so this rarely matters.

## 3. A key for the backend

**R2 Object Storage → Manage API tokens → Create API token**:

- Permission: **Object Read & Write**.
- Apply to **specific buckets only**: `myapp` and `myapp-public`.

Cloudflare shows the **Access Key ID**, the **Secret Access Key** (once) and the **S3 endpoint**, `https://<account id>.r2.cloudflarestorage.com`.

## 4. The settings

The app's, in `unobase/unobase.yaml`, its keys from the deployment ([backend-oracle-cloud.md](backend-oracle-cloud.md#4-the-files-on-the-vm), `backend.env`):

```yaml
# unobase/unobase.yaml
storage:
  type: s3
  public-url: https://files.example.com
  s3:
    endpoint: https://<account id>.r2.cloudflarestorage.com
    region: auto
    bucket: myapp
    public-bucket: myapp-public            # required with s3
    access-key: ${MYAPP_S3_ACCESS_KEY}
    secret-key: ${MYAPP_S3_SECRET_KEY}
    path-style: true
  # The limits (storage.md#limits)
  max-file-size-mb: 10
  allowed-types: [image/*, application/pdf]
```

The backend uses `storage.public-url` to build the URLs it returns. The [frontend configuration](frontend-cloudflare.md) uses the same setting for clients that call `client.storage.publicUrl(path)`.

```json
{ "backendUrl": "https://app.example.com", "storageUrl": "https://files.example.com" }
```

- The key is a secret, like the database password: in the server's `backend.env` (readable only by you), or in GitHub's secrets. Never in the repository.
- Without `storage.public-url`, the backend serves public files at `/api/storage/public/<path>`.
- To change domains, update the setting and regenerate the configuration. The database keeps each file's ID and path.

### Local development

Local settings inherit `unobase.yaml`. Override `storage.public-url` in the existing `storage` block in `unobase-local.yaml` so local uploads never point at production. For direct reads from RustFS, join the local `s3.endpoint` and `s3.public-bucket` with a slash. Use the port and bucket in your file.

```yaml
# unobase/unobase-local.yaml
storage:
  public-url: http://localhost:10103/myapp-public
  # Keep the existing s3 settings here.
```

For local disk or to read through the local backend, leave the key in place with an empty value (`public-url:`). New projects get this override from `unobase init`. Removing the key brings back the production URL.

Run `npx unobase backend-config` in the Unobase folder and restart the local backend. If the frontend builds URLs from paths, also run `npx unobase frontend-config`. Upload a picture and check that its returned `url` points to localhost.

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
| `S3 … failed: 404` with `NoSuchBucket` | A bucket name doesn't match | The names in the settings, as in the dashboard |
| Public file URLs point to the wrong host or return 404 | The backend uses the wrong `storage.public-url` or the domain points to the wrong bucket | Check the upload's `url`, the environment's `storage.public-url` and the domain on `myapp-public`. Regenerate the backend config and restart after changes. |
| An upload is refused with `413` or `415` | `storage.max-file-size-mb` or `storage.allowed-types` | Raise the limit, or allow the type ([storage.md](../features/storage.md#limits)) |
| The log says `storage = local disk` | `storage.type` is `local` for the environment the backend runs | Check the container gets `UB_ENV=production` (`backend.env`), and that environment's `storage` block |

## What Unobase doesn't do

- **Backups:** R2 keeps your files, but a file deleted through the app is gone. For files that matter, copy the buckets elsewhere on a schedule (e.g. `rclone sync` to another provider).
- **Resizing on demand** is separate from [processing images at upload](../features/storage.md#logical-buckets). Use an image service in front of the public bucket for additional sizes on demand.
- **Moving files from local disk to R2:** switching `storage.type` doesn't move the files already there: [the steps](../features/storage.md#moving-to-another-storage).
