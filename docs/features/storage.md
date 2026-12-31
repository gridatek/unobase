# Storage

Demo shows profile pictures and Shop has a product gallery. Both use the same local disk or S3 storage feature.

See also: [architecture.md](../contributing/architecture.md) · [backend.md](../get-started/backend.md) · [authentication.md](../auth/authentication.md)

## Decisions

- **Two kinds of files:**
  - **Private** (default): only the user who uploaded it can download it, through the backend, and [who its bucket's rule lets in](#private-files-for-others-too).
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
private download:  frontend  →  backend (may I read it?) →  private store
delete:            frontend  →  backend (is it mine?)    →  its row, then its content
public file:       browser   →  public bucket / CDN                (no backend)
```

### Endpoints

| Endpoint | Action |
|---|---|
| `POST /api/storage/files` (multipart: field `file`, optional `bucket` or `public=true`) | Upload |
| `/api/storage/uploads` | Upload [in parts](#large-files), which goes on after a cut |
| `GET /api/storage/files` | My files (each with `public`), the newest 100, [then the older ones](#listing) |
| `GET /api/storage/files/{id}` | Download one of my files, or [one its bucket lets me read](#private-files-for-others-too) |
| `DELETE /api/storage/files/{id}` | Delete one of my files |
| `GET /api/storage/public/{path}` | A public file, for anyone: for local storage, which has no web address of its own |
| `GET /api/storage/temporary/{id}` | A private file, for who has [its link](#temporary-links) |

Any other file answers `404`, so its existence is not revealed. A user's files and their list are never kept by a shared cache (`Cache-Control: private`).

### Uploading

The file is in your database and its content in the storage: both, or neither, whatever fails and when.

1. The backend notes the path in `ub.deleted_files`, to remove in an hour.
2. It writes the content.
3. In one statement, the file's row takes the place of the note.

When the backend is killed, or the database lost, in the middle, the content goes after the hour. If only the database's answer is lost, the app gets an error, and the file is there, whole.

### Large files

A cut in the middle of a film shouldn't make the user send it all again. Over 8 MB, `client.storage.upload()` sends the file in parts of 8 MB, and after a cut (a train, another network, a backend that restarts) it goes on where it was, by itself:

```ts
const file = await client.storage.upload(film, {
  onProgress: (sent, total) => (bar.value = sent / total),
  signal: stop.signal, // to let the user cancel
});
```

- **The same rules, before the first byte.** A file that is too large, or of a refused type, isn't sent at all.
- **Five minutes without a connection, and it stops trying:** the error is `fetch`'s own. A new `upload()` starts over.
- **The file is there when it is whole**, not before: neither in `list()` nor in `ub.files`. An upload left aside goes after a day, with its content.
- **A slow S3 slows only the uploads.** Each part on its way there keeps a connection to the database, and parts take at most half of `db.pool-size`. The others wait for their turn, 10 seconds and 16 of them at most: then the backend answers `503`, and `client.storage.upload()` tries again by itself.
- **Not the pictures of a bucket that [converts them](#logical-buckets):** the backend needs them whole, so they are sent so.
- **A proxy only has to let 8 MB pass at a time.** nginx refuses more than 1 MB unless told otherwise: `client_max_body_size 10m`.

**To go on even after the page was closed, or in an iOS or Android app,** use a client of [tus](https://tus.io), the open protocol that `/api/storage/uploads` speaks: [tus-js-client](https://github.com/tus/tus-js-client), [Uppy](https://uppy.io/docs/tus/), [TUSKit](https://github.com/tus/TUSKit), [tus-android-client](https://github.com/tus/tus-android-client).

```ts
import type { StoredFile } from '@unobase/client';
import { Upload } from 'tus-js-client';

const upload = new Upload(film, {
  endpoint: '/api/storage/uploads',
  chunkSize: 8 * 1024 * 1024, // no less: the backend keeps 8 MB at a time
  metadata: { filename: film.name, filetype: film.type }, // and bucket, or public: 'true'
  onSuccess: async () => {
    const id = upload.url!.split('/').at(-1);
    const file = await client.get<StoredFile>(`/api/storage/uploads/${id}`);
  },
});
// The browser remembers the uploads that didn't end: the user chooses the same file again.
const [previous] = await upload.findPreviousUploads();
if (previous) upload.resumeFromPreviousUpload(previous);
upload.start();
```

The cookie is sent when the page and the API have the same origin. With a token: `headers: { Authorization: \`Bearer ${token}\` }`.

The protocol's `creation`, `expiration` and `termination` extensions are there. Tested in `framework/packages/storage/test/uploads.it.ts`, with tus's own client too, and on S3 in `s3.it.ts`.

### Downloading

The backend answers as browsers expect of a server of files, for private files and for the public ones it serves:

- **Parts of a file** (`Range`: `206`, or `416` past its end): `<video>` and `<audio>` can go to any moment, and a download that was cut goes on where it stopped. Only that part is read from the storage. Several parts in one request: the whole file.
- **An `ETag`:** a file the browser still has isn't sent again (`304`). The backend still checks first that the user may read it, and that the storage has it.
- **From an app on another origin** ([`cors-origins`](../deploy/README.md#b-the-api-on-its-own-origin)), `fetch` can send `Range`, `If-Range` and `If-None-Match`, and read `ETag`, `Content-Range` and `Accept-Ranges`: enough to go on with a download.

A public bucket does this itself.

### Temporary links

A link to a private file that works without a login, until its time: an invoice in an email, or a private photo in `<img src>` when the app has a token and no cookie. `3600` is in seconds:

```ts
const url = await ub.temporaryUrl(file.id, 3600);
await ub.sendEmailToUser(user.id, 'Your invoice', `It is here for an hour: ${url}`);
```

In SQL, with the rows of a list, so the app asks once:

```sql
CREATE OR REPLACE FUNCTION fn.my_photos()
RETURNS TABLE (id uuid, title text, url text)
LANGUAGE sql STABLE
AS $$
    SELECT p.id, p.title, ub.temporary_url(p.file_id, 3600) FROM public.photos p WHERE p.user_id = ub.user_id()
$$;
```

- **Only for the caller's own files.** For another's, or one that doesn't exist, the answer is null. When your code has checked that they may read it, it says so: in Node, `ub.db.asSystem(() => ub.temporaryUrl(id, 3600))`; in SQL, a function that is `SECURITY DEFINER`. A job of the application may link to any file.
- **Whoever has the link has the file,** as with a key: choose a short time, and don't put it in a log. It can't be withdrawn alone. It stops at its time, or when the file is deleted. To stop them all at once: `UPDATE ub.storage_key SET key = DEFAULT`.
- **Save the file's id, never the link.** Ask for a new one each time you show the file.
- **It downloads the file, under its name.** `<img>`, `<video>` and `<audio>` show it all the same.
- **The address is the backend's** (`backend.url`), on local disk and on S3.

Tested in `framework/packages/storage/test/temporary-urls.it.ts`.

### Deleting

Delete the row, and the content follows: with the endpoint, with the user's account, or in your SQL (`DELETE FROM ub.files`, `DELETE FROM ub.users`).

- **At once for everyone who asks the backend:** without its row, a file is `404`.
- **The content goes just after the transaction:** the database notes its path in `ub.deleted_files`, and a running backend removes it from the storage.
- **If the storage fails,** the backend says so in its log and tries again every minute. A backend that starts removes what is left. A slow storage holds no connection to the database.
- **A file your tables still use** isn't deleted: `400 invalid_input` with the name of the constraint, unless yours says `ON DELETE SET NULL` or `CASCADE`.

### Listing

`client.storage.list()` answers the newest 100 files of the user, and where the older ones start:

```ts
const { files, older } = await client.storage.list();
if (older) await client.storage.list({ before: older }); // the 100 before them
```

- **`older` is `null`** when these are the last.
- **A file sent or deleted meanwhile** neither repeats nor skips another.
- **Another order, a search, or only some of them:** a function on your own table that refers to the files, as [below](#example-a-profile-picture).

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

## Logical buckets

A bucket in `storage()` is a set of upload rules in the backend. All logical buckets use the same two physical stores. There are no new S3 buckets or services to deploy. Install `sharp` in the backend for image processing (`npm install sharp@^0.35.6`). Ordinary storage has no image dependency.

For a one-app build using image processing, keep `sharp` external and install it on the server for its operating system and CPU.

- In the [Vite quick start](../../README.md#4-the-api-and-the-server), change the `resolve` line under `environments.ssr` in `vite.config.ts` to `resolve: command === 'build' ? { noExternal: true, external: ['sharp'] } : {}`. Vite gives [explicitly external dependencies](https://vite.dev/config/ssr-options#ssr-external) priority over `noExternal: true`.
- With Angular, add `"externalDependencies": ["sharp"]` to the build options, or append `"sharp"` to the existing list.
- With esbuild, use `--external:sharp`.

```ts
storage({
  buckets: {
    avatars: { public: true, temporary: true, maxFileSizeMb: 5, image: { width: 256, height: 256 } },
    products: { public: true, temporary: true, role: 'admin', image: { width: 1440, thumbnail: 400 } },
  },
})
```

- With buckets configured, every upload must name one. Demo also accepts ordinary uploads with `allowUnbucketed: true`. Projects using `storage()` without options keep their existing API.
- Pick a bucket with `client.storage.upload(file, { bucket: 'avatars' })`. The backend sets visibility (private by default), checks the uploader's role if specified and applies both deployment and bucket limits. A client cannot override the bucket with `public`.
- A bucket's `allowedTypes` accepts `type/subtype` or `type/*`, ignores case and applies in addition to `storage.allowed-types`.
- `image` requires a decodable JPEG, PNG or WebP matching the declared type, up to 40 million input pixels. The backend applies orientation and writes a WebP without the original metadata. Only the first frame is used. A converted file uses the `.webp` extension and `image/webp` content type. It does not keep the original bytes.
- Width alone fits inside a square of that size without enlarging. With a height too, the picture is cropped to fill the exact rectangle. A public image can have a smaller `thumbnail` that preserves its proportions. Both objects have fresh paths, are ready when the upload returns, and are deleted together. Budget CPU and memory for decoding during the upload.
- `temporary` schedules removal after one hour. Public pictures **are readable immediately** by anyone with the path. Temporary controls cleanup, not confidentiality. For confidential drafts use private storage.
- To keep a temporary upload, call `ub.claim_upload(file_id, 'avatars')` in the transaction saving its reference. It returns false for a wrong owner, wrong bucket, expired or previously claimed upload. Refuse the save on false. A rollback leaves the upload temporary. Personal files may be public or private. Only public files can be transferred to the application. An expired file still protected by a foreign key stays until its reference is removed. Other files are cleaned up independently.

The same helpers work from a Node route. Use `ub.db.transaction` so claiming the upload and saving its reference commit together.

```ts
import { ApiError } from '@unobase/core';

await ub.db.transaction(async (sql) => {
  if (!(await ub.claimUpload(fileId, 'avatars'))) {
    throw ApiError.badRequest('invalid_input', 'Choose a new avatar upload');
  }
  await sql`INSERT INTO public.profiles (user_id, avatar_file_id) VALUES (ub.user_id(), ${fileId})
    ON CONFLICT (user_id) DO UPDATE SET avatar_file_id = excluded.avatar_file_id`;
});
const url = await ub.publicUrl(fileId);
const thumbnail = await ub.thumbnailUrl(fileId);
```

In a request or job, use `ub.publicUrl(id)` or `ub.thumbnailUrl(id)`. For SQL, call `ub.public_url(id)` or `ub.thumbnail_url(id)` through the `sql` argument of `ub.db.transaction` (or `ub.db.asSystem` for privileged work). The backend sets the base URL on that transaction. A query on the raw pool (`ub.db.sql`) returns a relative `/api/storage/public/…` path even with a CDN configured. A browser resolves that path against the frontend's origin.

## Private files for others too

A screenshot in a support ticket, an invoice, a photo in a private conversation: several people read it, and nobody else. The bucket's **`authorize`** says who, besides the user who uploaded it. From `projects/helpdesk`:

```ts
storage({
  buckets: {
    attachments: {
      temporary: true, // gone after an hour if no message has it
      maxFileSizeMb: 5,
      authorize: async (file, ub) => {
        const found = await ub.db.transaction((sql) => sql`
          SELECT 1 FROM public.messages m JOIN public.tickets t ON t.id = m.ticket_id
          WHERE m.file_id = ${file.id} AND (t.user_id = ub.user_id() OR ub.has_role('agent'))`);
        return found.length > 0;
      },
    },
  },
})
```

```ts
// The app: send the file, then the message that has it.
const sent = await client.storage.upload(input.files[0], { bucket: 'attachments' });
await client.rpc('reply', { ticket_id, body, file_id: sent.id, file_name: sent.name });
// The others:
const content = await client.storage.download(message.file_id);
```

- **The rule is asked at each download**, as the user who asks, like a [channel's](realtime.md#channels). A message deleted, or a role withdrawn, closes the file at once.
- **Only `true` lets in.** Anything else, or `ub.hasRoleOrThrow()`, is a `404`. An `ApiError` you throw is answered as it is. Any other error, your SQL's too, is a `500`: what went wrong is in your backend's log, not in the answer.
- **`file`** has `id`, `name`, `size`, `contentType`, `bucket`, `ownerId` and `createdAt`.
- **To read, only.** The file stays its uploader's: it is in their list, they alone delete it, and it goes with their account. Give your column `ON DELETE SET NULL`.
- **A login is needed**, and a `public` bucket has no rule: the backend refuses to start with both.

> **Check whose file it is when you save its id.** Whoever can name any file in a message of their own can then read it. `ub.claim_upload` does it, for a `temporary` bucket: the file is the caller's, of this bucket, and used once.
>
> ```sql
> IF NOT ub.claim_upload(file_id, 'attachments') THEN
>     RAISE EXCEPTION 'Send the file again' USING ERRCODE = 'P0001';
> END IF;
> ```

## Example: a profile picture

From the upload to the page, as the demo does it (`projects/demo`).

**1. The user picks a photo** (frontend). The backend checks the login and the limits, and puts it in the public store:

```ts
const picture = await client.storage.upload(input.files[0], { bucket: 'avatars' });
```

**2. The app saves it on the profile** (SQL, `unobase/db/functions/R__2_090_profiles.sql`):

```ts
const profile = await client.rpc('set_avatar', { file_id: picture.id });
```

`set_avatar` claims the caller's new upload and saves its ID in `public.profiles.avatar_file_id`. The column references `ub.files` with `ON DELETE SET NULL`. Deleting the file removes the picture. Both `set_avatar` and `my_profile` return `ub.public_url(avatar_file_id) AS avatar_url`. It is null for a missing or private file.

**3. The page uses the URL directly.**

```html
@if (profile.avatar_url) {
  <img [src]="profile.avatar_url" alt="Profile picture" />
}
```

Public uploads and file listings also include `url`, plus `thumbnailUrl` when a thumbnail exists. Private files omit both fields. Use `client.storage.download(id)` for those, or [a temporary link](#temporary-links).

Store the file ID and generate URLs when reading. Set `storage.public-url` to the public bucket or CDN base URL and regenerate the backend configuration with `unobase backend-config`. By default the backend uses `<backend.url>/api/storage/public/<path>`. Changing the domain needs no database updates.

If you need the object keys, `ub.public_path(id)` and `ub.thumbnail_path(id)` still return paths. A client with a path can use `client.storage.publicUrl(path)` with its own `storageUrl`.

- **No cache to clear:** a new picture is a new file, with a new path, so a new URL: browsers and CDNs never show the old one. The old file's URL stops being used (a browser that already loaded it may keep it for up to a day).
- **Changing the picture:** upload the new one and call `set_avatar`. The profile trigger deletes the managed avatar it actually replaced, even with concurrent updates. Passing `null` removes the picture. Older uploads outside the avatars bucket remain personal files.

## Product galleries

Shop accepts up to eight pictures per product. The browser uploads each to `products`, then sends the ordered file IDs to `create_product`. SQL checks the admin role and calls `ub.claim_upload(id, 'products', true)` for each new picture. The last argument transfers the file to the application. It leaves the uploader's file list and survives deletion of that account. Only use this option for files your application will manage and delete itself.

The first image is the cover. The catalog returns `image_url` from `ub.thumbnail_url(id)`, which falls back to the full image when there is no thumbnail. The ordered `image_urls` array contains full-size URLs from `ub.public_url(id)`.

```html
@if (product.image_url) {
  <a [href]="product.image_urls[0]"><img [src]="product.image_url" [alt]="product.name" /></a>
}
```

An admin sends the previous and desired lists to `set_product_images`. If another admin edited the gallery first, refresh and try again. Removing a picture or deleting the product removes files after their last gallery reference disappears. See `projects/shop/unobase/db/functions/R__2_020_products.sql`.

## Setting up the public bucket

Step by step on Cloudflare R2, both buckets and the key: [storage-r2.md](../deploy/storage-r2.md).

| Storage | What to do | `storage.public-url` |
|---|---|---|
| Cloudflare R2 | A second bucket with public access (an `r2.dev` address or a custom domain): R2 makes a whole bucket public, not a folder | `https://files.example.com` |
| AWS S3 | A second bucket with a policy allowing `s3:GetObject` to everyone, usually behind CloudFront | the CloudFront or bucket URL |
| RustFS (local Docker) | Nothing: with `storage.s3.create-bucket: true` the backend creates it with that policy, and gives it to a bucket that has none | `http://localhost:10103/demo-public` |

- **Read-only for everyone:** the policy allows reading files, not listing or writing them. Writes still go through the backend.
- **When served by the backend** (`/api/storage/public/<path>`): cached for a day and, as private files are too, never sniffed as another type (`X-Content-Type-Options: nosniff`), and sandboxed (`Content-Security-Policy`), so an uploaded HTML or SVG file can't run scripts on the backend's origin. A public bucket on its own domain is isolated by its origin.
- **A deleted file** disappears from the bucket [just after](#deleting); a CDN or a browser may keep a cached copy for a while.

## Limits

Set per deployment:

| Setting | Meaning | `unobase init` writes |
|---|---|---|
| `storage.max-file-size-mb` | The largest file accepted, from 1 to 1024 MB. Larger: `413 payload_too_large` | `10` |
| `storage.allowed-types` | The content types accepted, a list: `type/subtype` or `type/*`, e.g. `[image/*, application/pdf]`. Others: `415 unsupported_type` | Nothing: any type |

- The content type is the one the browser declares (from the file's extension), not read from the bytes: a guard against mistakes, not against a false type.
- Deployment limits apply to every upload. [Logical buckets](#logical-buckets) can narrow them. Image buckets also check the bytes.
- A wrong value stops the backend at startup, with the reason.
- **Memory:** while it is received, an upload takes about 3 times its size in the backend's memory: 30 MB for a file of 10 MB, 3 GB for one of 1 GB. Set the largest size to what your server can hold, a few uploads at once.
- A proxy in front of the backend must accept bodies at least that large, so the backend decides and answers with its JSON error.

> **Local S3:** Docker Compose includes **RustFS** (S3-compatible). Set `storage.type: s3` in `unobase/unobase-local.yaml` to use it: its address, keys and buckets are written there already (`unobase init` writes them), and the buckets are created automatically (`storage.s3.create-bucket: true`). Console: http://localhost:10104. If you configure a production bucket, [override its public URL locally](../deploy/storage-r2.md#local-development). CI tests both local and S3 storage.

## Storage table

File records live in `ub.files`. Like the auth tables, it comes with the framework's SQL (`framework/packages/core/sql/migrations/V4__create_storage.sql`), updated with the framework.

| `ub.files` | |
|---|---|
| `id` | File identifier |
| `owner_id` | → `ub.users.id`, null for application-owned files |
| `bucket` | Logical bucket, null for ordinary uploads |
| `expires_at` | When an unclaimed temporary file becomes eligible for removal |
| `thumbnail_path`, `thumbnail_size` | Optional second object in the same store and its byte count |
| `name` | Original file name |
| `path` | Where the file is stored: its key in the bucket, or its file name in the folder, unique. Today its id. The backend appends the path to the public base URL |
| `store` | The storage it is in: [`local`, `local/public`, or its bucket's address](#moving-to-another-storage) |
| `size` | Size in bytes |
| `content_type` | e.g. `image/png` |
| `public` | In the public store: anyone can read it (default `false`) |
| `created_at` | Upload date |

`ub.uploads` has the [uploads in parts](#large-files): those in progress, and for a day those that ended (`done`). `received` says how much has arrived.

`ub.deleted_files` has the paths whose content is still to be [removed](#deleting) (`path`, `store`, `remove_at`), and those of [uploads in progress](#uploading): empty most of the time. To see what the storage refuses to remove:

```sql
SELECT path, store, remove_at FROM ub.deleted_files ORDER BY remove_at;
```

## Tests

- **Integration (real PostgreSQL):** `framework/packages/storage/test/storage.it.ts` (contents removed with their rows, whoever deletes them, again until the storage answers; an upload that fails, with the storage, the database or both; a slow storage; who a bucket's rule lets in; another bucket, files moved meanwhile; the limit; the list, 100 at a time; caches; parts of a file), `framework/packages/core/test/endpoints.it.ts` (the endpoints, private and public files, limits) and `framework/packages/storage/test/s3.it.ts` (S3, on RustFS).
- **E2E (CI):** the demo's profile picture, on local disk and on S3, and a file from a customer to an agent on the helpdesk.

## Later

Making an existing file public or private, and direct uploads to S3.
