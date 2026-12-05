# Storage

> Status: draft — POC, kept simple on purpose.

See also: [architecture.md](architecture.md) · [backend.md](backend.md) · [authentication.md](authentication.md)

## Decisions

- **Private files only:** a file can be accessed only by the user who uploaded it.
- **Everything goes through `backend`:** upload, download and delete are `backend` endpoints. The frontend never talks to the storage directly (same rule as the database — see [Access rule](architecture.md#access-rule)).
- **Storage location is a config setting**, with two options:

| Option | Use |
|---|---|
| **Local disk** (default) | Local development, single server |
| **S3-compatible** (Cloudflare R2, AWS S3, RustFS…) | Production |

Switching between them changes only configuration, not code.

## How it works

```text
frontend  →  backend  →  checks the user owns the file  →  local disk or S3
```

- **Upload:** `backend` checks the user is logged in, saves the file, and records it in `storage.files`.
- **Download / delete:** `backend` checks in `storage.files` that the user is the owner, then serves or deletes the file.

### Endpoints

| Endpoint | Action |
|---|---|
| `POST /storage/files` (multipart, field `file`) | Upload |
| `GET /storage/files` | List my files |
| `GET /storage/files/{id}` | Download |
| `DELETE /storage/files/{id}` | Delete |

Another user's file answers `404`, so its existence is not revealed.

> **Local S3:** Docker Compose includes **RustFS** (S3-compatible). Set `UB_STORAGE_TYPE=s3` in `.env` to use it; the bucket is created automatically (`UB_S3_CREATE_BUCKET=true`). Console: http://localhost:10104. CI tests both local and S3 storage.

## Storage table

File records live in their own `storage` schema. Like the auth tables, the table comes as a starter migration in the project's `db/migrations/`, and the developer can change it.

| `storage.files` | |
|---|---|
| `id` | File identifier |
| `owner_id` | → `auth.users.id` |
| `name` | Original file name |
| `path` | Where the file is stored (disk path or S3 key) |
| `size` | Size in bytes |
| `content_type` | e.g. `image/png` |
| `created_at` | Upload date |

## Later (not in the POC)

Public files, sharing files with other users, presigned URLs (direct upload to S3), file size and type limits, image resizing.
