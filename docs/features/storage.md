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
| **Local disk** (`storage.type: local`; the backend starts only if it can write there) | `storage.local.path` (relative: from `unobase.yaml`'s folder, e.g. `unobase/data/storage`, whichever folder the backend starts in) | its `public` folder, served by the backend at `/api/storage/public/<path>` | Local development, single server |
| **S3-compatible** (Cloudflare R2, AWS S3, RustFS…) | `storage.s3.bucket` | `storage.s3.public-bucket` (e.g. `<bucket>-public`, never the same bucket: the backend refuses it), read by browsers directly | Production |

Switching between them changes only configuration, not code. Files already there are [yours to move](#moving-to-another-storage).

## How it works

```text
upload:            frontend  →  backend (login, limits)  →  private or public store
private download:  frontend  →  backend (is it mine?)    →  private store
delete:            frontend  →  backend (is it mine?)    →  its row, then its content
public file:       browser   →  public bucket / CDN                (no backend)
```

### Endpoints

| Endpoint | Action |
|---|---|
| `POST /api/storage/files` (multipart: field `file`, optional field `public=true`) | Upload |
| `GET /api/storage/files` | List my files (each with `public`) |
| `GET /api/storage/files/{id}` | Download one of my files |
| `DELETE /api/storage/files/{id}` | Delete one of my files |
| `GET /api/storage/public/{path}` | A public file, for anyone: for local storage, which has no web address of its own |

Another user's file answers `404`, so its existence is not revealed. A user's files and their list are never kept by a shared cache (`Cache-Control: private`).

### Uploading

The file is in your database and its content in the storage: both, or neither, whatever fails and when.

1. The backend notes the path in `ub.deleted_files`, to remove in an hour.
2. It writes the content.
3. In one statement, the file's row takes the place of the note.

When the backend is killed, or the database lost, in the middle, the content goes after the hour. If only the database's answer is lost, the app gets an error, and the file is there, whole.

### Deleting

Delete the row, and the content follows: with the endpoint, with the user's account, or in your SQL (`DELETE FROM ub.files`, `DELETE FROM ub.users`).

- **At once for everyone who asks the backend:** without its row, a file is `404`.
- **The content goes just after the transaction:** the database notes its path in `ub.deleted_files`, and a running backend removes it from the storage.
- **If the storage fails,** the backend says so in its log and tries again every minute. A backend that starts removes what is left. A slow storage holds no connection to the database.
- **A file your tables still use** isn't deleted: `400 invalid_input` with the name of the constraint, unless yours says `ON DELETE SET NULL` or `CASCADE`.

### Moving to another storage

Each file says where its content is, in `ub.files.store`: `local`, `local/public` (the `public` folder), or its bucket's address, `<endpoint>/<bucket>`. The backend reads files from the storage of the configuration, and removes contents only there: a copy of your database, for tests, never removes the files of the first.

The backend stops for the end of the move: a file deleted while it runs would stay in the new storage. With [rclone](https://rclone.org), `new` being the new storage in its configuration, from local disk to a bucket:

1. **Copy the files,** while the app runs. Both buckets are for this app only: `sync` deletes what else is there.

```bash
rclone sync unobase/data/storage        new:myapp        --exclude "/public/**"
rclone sync unobase/data/storage/public new:myapp-public
```

2. **Stop the backend.**
3. **The same commands again:** they bring what was uploaded meanwhile, and take away what was deleted.
4. **Say where the files are now,** with the database owner's account:

```sql
UPDATE ub.files         SET store = 'https://s3.example.com/myapp'        WHERE store = 'local';
UPDATE ub.files         SET store = 'https://s3.example.com/myapp-public' WHERE store = 'local/public';
UPDATE ub.deleted_files SET store = 'https://s3.example.com/myapp'        WHERE store = 'local';
UPDATE ub.deleted_files SET store = 'https://s3.example.com/myapp-public' WHERE store = 'local/public';
```

5. **Change the settings, and start the backend.**
6. **Empty the former storage:** files deleted by their users may still be in it.

- **From a bucket to another,** the same: `rclone sync old:myapp new:myapp`, and the former address in `WHERE store = …` (`SELECT DISTINCT store FROM ub.files` shows it).
- **From local disk, a bucket doesn't know the files' types.** Browsers still recognize photos, not SVG images. Give the public ones theirs, `content_type` in `ub.files`: `rclone copyto unobase/data/storage/public/<path> new:myapp-public/<path> --ignore-times --header-upload "Content-Type: image/svg+xml"`.
- **Without the fourth step,** the content of a file deleted stays, and the backend's log says so: `1 file(s) to remove are in local, which isn't the storage of the configuration`.

For local disk, another `storage.local.path` is the same storage: move the whole folder there.

## Example: a profile picture

From the upload to the page, as the demo does it (`projects/demo`).

**1. The user picks a photo** (frontend). The backend checks the login and the limits, and puts it in the public store:

```ts
const picture = await client.storage.upload(input.files[0], { public: true });
```

**2. The app saves it on the profile** (SQL, `unobase/db/functions/R__2_090_profiles.sql`):

```ts
const profile = await client.rpc('set_avatar', { file_id: picture.id });
```

`set_avatar` checks the file is a public file of the caller (`ub.is_my_public_file(id)`: requests can't read `ub.files` themselves), then saves its **id** in `public.profiles.avatar_file_id`. The column references `ub.files` with `ON DELETE SET NULL`: deleting the file removes the picture. It returns the profile with the picture's **path** (`avatar_path`, from `ub.public_path(id)`), as does `my_profile`.

**3. The page shows it**, the browser reading it straight from the storage:

```ts
const url = client.storage.publicUrl(profile.avatar_path); // https://files.example.com/<path>
```
```html
<img [src]="url" alt="Profile picture" />
```

- **Store the id (or the path), never the URL:** the URL is `<storageUrl>/<path>`, with `storageUrl` from the frontend's `config.json` ([deployment.md](../deploy/README.md#the-frontend)). Moving to another domain or adding a CDN changes one setting, no data. Every uploaded file has its `path` (`StoredFile.path`); today it is the file's id, and folders later (`avatars/<id>`) won't change the apps, which use the path.
- **No cache to clear:** a new picture is a new file, with a new path, so a new URL: browsers and CDNs never show the old one. The old file's URL stops being used (a browser that already loaded it may keep it for up to a day).
- **Changing the picture:** upload the new one, `set_avatar`, then delete the previous file (the demo's `changeAvatar`).
- **Without `storageUrl`** (local disk, or S3 without a public address yet): `publicUrl` points to the backend's `/api/storage/public/<path>`, which works everywhere, just not as cheaply.

### Setting up the public bucket

Step by step on Cloudflare R2, both buckets and the key: [storage-r2.md](../deploy/storage-r2.md).

| Storage | What to do | `storageUrl` |
|---|---|---|
| Cloudflare R2 | A second bucket with public access (an `r2.dev` address or a custom domain): R2 makes a whole bucket public, not a folder | `https://files.example.com` |
| AWS S3 | A second bucket with a policy allowing `s3:GetObject` to everyone, usually behind CloudFront | the CloudFront or bucket URL |
| RustFS (local Docker) | Nothing: with `storage.s3.create-bucket: true` the backend creates it with that policy, and gives it to a bucket that has none | `http://localhost:10103/demo-public` |

- **Read-only for everyone:** the policy allows reading files, not listing or writing them. Writes still go through the backend.
- **When served by the backend** (`/api/storage/public/<path>`): cached for a day, never sniffed as another type (`X-Content-Type-Options: nosniff`), and sandboxed (`Content-Security-Policy`), so an uploaded HTML or SVG file can't run scripts on the backend's origin. A public bucket on its own domain is isolated by its origin.
- **A deleted file** disappears from the bucket [just after](#deleting); a CDN or a browser may keep a cached copy for a while.

## Limits

Set per deployment:

| Setting | Meaning | `unobase init` writes |
|---|---|---|
| `storage.max-file-size-mb` | The largest file accepted, from 1 to 1024 MB. Larger: `413 payload_too_large` | `10` |
| `storage.allowed-types` | The content types accepted, a list: `type/subtype` or `type/*`, e.g. `[image/*, application/pdf]`. Others: `415 unsupported_type` | Nothing: any type |

- The content type is the one the browser declares (from the file's extension), not read from the bytes: a guard against mistakes, not against a false type.
- The limits apply to every upload. Limits per use (images only for avatars, PDFs for invoices) are for later.
- A wrong value stops the backend at startup, with the reason.
- **Memory:** while it is received, an upload takes about 3 times its size in the backend's memory: 30 MB for a file of 10 MB, 3 GB for one of 1 GB. Set the largest size to what your server can hold, a few uploads at once.
- A proxy in front of the backend must accept bodies at least that large, so the backend decides and answers with its JSON error.

> **Local S3:** Docker Compose includes **RustFS** (S3-compatible). Set `storage.type: s3` in `unobase/unobase-local.yaml` to use it: its address, keys and buckets are written there already (`unobase init` writes them), and the buckets are created automatically (`storage.s3.create-bucket: true`). Console: http://localhost:10104. CI tests both local and S3 storage.

## Storage table

File records live in `ub.files`. Like the auth tables, it comes with the framework's SQL (`framework/packages/core/sql/migrations/V4__create_storage.sql`), updated with the framework.

| `ub.files` | |
|---|---|
| `id` | File identifier |
| `owner_id` | → `ub.users.id` |
| `name` | Original file name |
| `path` | Where the file is stored: its key in the bucket, or its file name in the folder, unique. Today its id. A public file's URL is `<storageUrl>/<path>` |
| `store` | The storage it is in: [`local`, `local/public`, or its bucket's address](#moving-to-another-storage) |
| `size` | Size in bytes |
| `content_type` | e.g. `image/png` |
| `public` | In the public store: anyone can read it (default `false`) |
| `created_at` | Upload date |

`ub.deleted_files` has the paths whose content is still to be [removed](#deleting) (`path`, `store`, `remove_at`), and those of [uploads in progress](#uploading): empty most of the time. To see what the storage refuses to remove:

```sql
SELECT path, store, remove_at FROM ub.deleted_files ORDER BY remove_at;
```

## Tests

- **Integration (real PostgreSQL):** `framework/packages/storage/test/storage.it.ts` (contents removed with their rows, whoever deletes them, again until the storage answers; an upload that fails, with the storage, the database or both; a slow storage; another bucket, files moved meanwhile; the limit; caches), `framework/packages/core/test/endpoints.it.ts` (the endpoints, private and public files, limits) and `framework/packages/storage/test/s3.it.ts` (S3, on RustFS).
- **E2E (CI):** the demo's profile picture, on local disk and on S3.

## Later

Making an existing file public or private, sharing files with other users, presigned URLs (direct upload to S3, for large files), image resizing (thumbnails; a natural fit for [background jobs](jobs.md)), limits per use.
