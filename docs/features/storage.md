# Storage

> Status: built: private and public files, size and type limits, local disk or S3-compatible. The demo has a profile picture from upload to the page.

See also: [architecture.md](../contributing/architecture.md) · [backend.md](../get-started/backend.md) · [authentication.md](../auth/authentication.md)

## Decisions

- **Two kinds of files:**
  - **Private** (default): only the user who uploaded it can download it, through the backend.
  - **Public** (`public=true` at upload): anyone can read it, without logging in, **straight from the storage**: a public bucket, or a CDN in front of it. For what pages show to everyone: profile pictures, product photos, logos.
- **Uploads always go through `backend`:** it checks the login and the [limits](#limits), then writes to the storage. The frontend never writes to the storage directly (same rule as the database — see [Access rule](../contributing/architecture.md#access-rule)).
- **Storage location is a config setting**, with two options:

| Option | Private files | Public files | Use |
|---|---|---|---|
| **Local disk** (`storage.type: local`) | `storage.local.path` (relative: from `unobase.yaml`'s folder, e.g. `unobase/data/storage`, whichever folder the backend starts in) | its `public` folder, served by the backend at `/storage/public/<path>` | Local development, single server |
| **S3-compatible** (Cloudflare R2, AWS S3, RustFS…) | `storage.s3.bucket` | `storage.s3.public-bucket` (e.g. `<bucket>-public`), read by browsers directly | Production |

Switching between them changes only configuration, not code.

## How it works

```text
upload:            frontend  →  backend (login, limits)  →  private or public store
private download:  frontend  →  backend (is it mine?)    →  private store
public file:       browser   →  public bucket / CDN                (no backend)
```

### Endpoints

| Endpoint | Action |
|---|---|
| `POST /storage/files` (multipart: field `file`, optional field `public=true`) | Upload |
| `GET /storage/files` | List my files (each with `public`) |
| `GET /storage/files/{id}` | Download one of my files |
| `DELETE /storage/files/{id}` | Delete one of my files |
| `GET /storage/public/{path}` | A public file, for anyone: for local storage, which has no web address of its own |

Another user's file answers `404`, so its existence is not revealed.

## Example: a profile picture

From the upload to the page, as the demo does it (`projects/demo`).

**1. The user picks a photo** (frontend). The backend checks the login and the limits, and puts it in the public store:

```ts
const picture = await client.storage.upload(input.files[0], { public: true });
```

**2. The app saves it on the profile** (SQL, `unobase/db/functions/R__1_090_profiles.sql`):

```ts
const profile = await client.rpc('set_avatar', { fileId: picture.id });
```

`set_avatar` checks the file is a public file of the caller (`ub_storage.is_my_public_file(id)`: request roles can't read `ub_storage.files` themselves), then saves its **id** in `protected.profiles.avatar_file_id`. The column references `ub_storage.files` with `ON DELETE SET NULL`: deleting the file removes the picture. It returns the profile with the picture's **path** (`avatarPath` in the JSON, the column `avatar_path`, from `ub_storage.public_path(id)`), as does `my_profile`.

**3. The page shows it**, the browser reading it straight from the storage:

```ts
const url = client.storage.publicUrl(profile.avatarPath); // https://files.example.com/<path>
```
```html
<img [src]="url" alt="Profile picture" />
```

- **Store the id (or the path), never the URL:** the URL is `<storageUrl>/<path>`, with `storageUrl` from the frontend's `config.json` ([deployment.md](../deploy/README.md#the-frontend)). Moving to another domain or adding a CDN changes one setting, no data. Every uploaded file has its `path` (`StoredFile.path`); today it is the file's id, and folders later (`avatars/<id>`) won't change the apps, which use the path.
- **No cache to clear:** a new picture is a new file, with a new path, so a new URL: browsers and CDNs never show the old one. The old file's URL stops being used (a browser that already loaded it may keep it for up to a day).
- **Changing the picture:** upload the new one, `set_avatar`, then delete the previous file (the demo's `changeAvatar`).
- **Without `storageUrl`** (local disk, or S3 without a public address yet): `publicUrl` points to the backend's `/storage/public/<path>`, which works everywhere, just not as cheaply.

### Setting up the public bucket

Step by step on Cloudflare R2, both buckets and the key: [guides/storage-r2.md](../deploy/storage-r2.md).

| Storage | What to do | `storageUrl` |
|---|---|---|
| Cloudflare R2 | A second bucket with public access (an `r2.dev` address or a custom domain): R2 makes a whole bucket public, not a folder | `https://files.example.com` |
| AWS S3 | A second bucket with a policy allowing `s3:GetObject` to everyone, usually behind CloudFront | the CloudFront or bucket URL |
| RustFS (local Docker) | Nothing: with `storage.s3.create-bucket: true` the backend creates it with that policy | `http://localhost:10103/demo-public` |

- **Read-only for everyone:** the policy allows reading files, not listing or writing them. Writes still go through the backend.
- **When served by the backend** (`/storage/public/<path>`): cached for a day, never sniffed as another type (`X-Content-Type-Options: nosniff`), and sandboxed (`Content-Security-Policy`), so an uploaded HTML or SVG file can't run scripts on the backend's origin. A public bucket on its own domain is isolated by its origin.
- **A deleted file** disappears from the bucket at once; a CDN or a browser may keep a cached copy for a while.

## Limits

Set per deployment:

| Setting | Meaning | Default |
|---|---|---|
| `storage.max-file-size-mb` | The largest file accepted, from 1 to 1024 MB. Larger: `413 payload_too_large` | `10` |
| `storage.allowed-types` | The content types accepted, a list: `type/subtype` or `type/*`, e.g. `[image/*, application/pdf]`. Others: `415 unsupported_type` | empty: any |

- The content type is the one the browser declares (from the file's extension), not read from the bytes: a guard against mistakes, not against a false type.
- The limits apply to every upload. Limits per use (images only for avatars, PDFs for invoices) are for later.
- A wrong value stops the backend at startup, with the reason.
- A proxy in front of the backend must accept bodies at least that large, so the backend decides and answers with its JSON error.

> **Local S3:** Docker Compose includes **RustFS** (S3-compatible). Set `storage.type: s3` in `unobase/unobase-local.yaml` to use it: its address, keys and buckets are written there already (`unobase init` writes them), and the buckets are created automatically (`storage.s3.create-bucket: true`). Console: http://localhost:10104. CI tests both local and S3 storage.

## Storage table

File records live in their own `ub_storage` schema. Like the auth tables, it comes with the framework's SQL (`framework/packages/core/sql/migrations/V5__create_storage.sql`), updated with the framework.

| `ub_storage.files` | |
|---|---|
| `id` | File identifier |
| `owner_id` | → `ub_auth.users.id` |
| `name` | Original file name |
| `path` | Where the file is stored: its key in the bucket, or its file name in the folder. Today its id. A public file's URL is `<storageUrl>/<path>` |
| `size` | Size in bytes |
| `content_type` | e.g. `image/png` |
| `public` | In the public store: anyone can read it (default `false`) |
| `created_at` | Upload date |

## Later

Making an existing file public or private, sharing files with other users, presigned URLs (direct upload to S3, for large files), image resizing (thumbnails; a natural fit for [background jobs](jobs.md)), limits per use.
