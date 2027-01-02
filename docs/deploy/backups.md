# Backing up a project

A usable copy includes the PostgreSQL dump, the contents of both file stores and the app version and configuration that read them. Save secrets separately. Keep the backup private and encrypted, and rehearse a restore on an isolated server with no outbound mail or webhooks.

To work on production's data at home, don't restore a backup there: [`unobase pull`](copy-production.md) copies the database without the personal data, the passwords and the jobs.

## Before restarting workers

**An email can be sent twice.** If the dump contained a waiting email, sending it after the dump does not change the copy. Starting workers on the restored database sends it again. The same applies to payments, webhooks and other external actions. A job that was running can be claimed again when its lease expires if it has attempts left. A schedule whose next run is past can also fire.

Keep all backends and standalone workers stopped. Inspect the restored queue as the database owner.

```sql
SELECT id, kind, status, attempts, max_attempts, locked_until, run_at
FROM ub.jobs WHERE status IN ('pending', 'running') ORDER BY id;
SELECT name, kind, next_run_at FROM ub.schedules ORDER BY next_run_at;
```

Compare these rows with delivery records outside the database. Keep work that still needs to run. For an action already completed, reconcile its application data and retire that specific job before restarting. For example, after verifying the ID and the external outcome, mark it complete in a transaction on the isolated copy.

```sql
BEGIN;
UPDATE ub.jobs SET status = 'done', finished_at = now(), locked_until = NULL
WHERE id = 123 AND status IN ('pending', 'running')
RETURNING id, kind;
-- This rehearsal leaves the queue unchanged. Verify the row before choosing to commit.
ROLLBACK;
```

Use stable operation IDs with providers that support deduplication. A fresh dump cannot tell which later effects succeeded. Dropping every job would also discard work that nobody has done.

## A scheduled off-site copy

This GitHub Actions example runs at 02:17 UTC and can also run by hand. It makes a full copy daily, so budget for 30 copies of both buckets. Use a dedicated private destination bucket and keep a separate protected copy if the backup credentials themselves could be lost or misused.

Create three buckets in advance. In `rclone config`, name the read-only connection to the app's two S3 buckets `live` and the backup connection `vault`. Give the backup account access only to the destination prefix, including listing and deleting expired copies. Replace the three bucket names in the workflow. Set two Actions secrets.

- `BACKUP_DATABASE_URL` is the owner's direct PostgreSQL connection URI, for example `postgresql://owner:PASSWORD@db.example.com:5432/myapp?sslmode=verify-full&sslrootcert=/certs/root.crt`. Use the host name on the server certificate and percent-encode special characters in the password.
- `BACKUP_RCLONE_CONF` contains the two rclone configuration sections, including their provider, endpoint and credentials. Use credentials intended for unattended use.

`pg_dump` runs inside the PostgreSQL container. The workflow mounts the Ubuntu runner's CA bundle read-only at `/certs/root.crt` inside that container so [`verify-full`](https://www.postgresql.org/docs/19/libpq-ssl.html) can check the certificate chain and host name. If your provider uses its own CA, save its PEM file on the runner before the backup step and set `BACKUP_CA_FILE` to its absolute path. Keep the same `sslrootcert` path in the URI.

```yaml
# .github/workflows/backup.yml
name: Backup
on:
  schedule:
    - cron: '17 2 * * *'
  workflow_dispatch:
permissions: {}
concurrency: myapp-backup
jobs:
  backup:
    runs-on: ubuntu-latest
    steps:
      - name: Save the database and both file stores
        shell: bash
        env:
          DATABASE_URL: ${{ secrets.BACKUP_DATABASE_URL }}
          RCLONE_CONF: ${{ secrets.BACKUP_RCLONE_CONF }}
        run: |
          set -euo pipefail
          umask 077
          cd "$(mktemp -d)"
          trap 'rm -f rclone.conf database.dump copies' EXIT
          printf '%s\n' "$RCLONE_CONF" > rclone.conf
          files() {
            docker run --rm -v "$PWD:/data:ro" rclone/rclone:1.76.1 \
              --config /data/rclone.conf --s3-no-check-bucket "$@"
          }
          root=vault:myapp-backups/daily
          copy="$root/$(date -u +%Y%m%dT%H%M%SZ)"
          ca="${BACKUP_CA_FILE:-/etc/ssl/certs/ca-certificates.crt}"
          docker run --rm -e DATABASE_URL \
            --mount "type=bind,src=$ca,dst=/certs/root.crt,readonly" postgres:19 \
            sh -ec 'pg_dump --format=custom "$DATABASE_URL"' > database.dump
          files copy live:myapp "$copy/private"
          files copy live:myapp-public "$copy/public"
          files copyto /data/database.dump "$copy/database.dump"
          cutoff=$(date -u -d '30 days ago' +%Y%m%dT%H%M%SZ)
          files lsf "$root" --dirs-only > copies
          while read -r dir; do
            if [[ "$dir" =~ ^[0-9]{8}T[0-9]{6}Z/$ && "$dir" < "$cutoff/" ]]; then
              files purge "$root/$dir"
            fi
          done < copies
```

Investigate failed runs. Only restore a directory containing `database.dump`, which is uploaded last. Retention uses the directory timestamp so an old document copied today stays with today's backup. Versioned buckets can retain deleted object versions according to their lifecycle rules.

## Restoring files and rows together

For an exact match, pause writes and file cleanup on every instance for the entire snapshot, or use coordinated provider snapshots. The scheduled job alone cannot freeze a live app. A deletion after the dump can leave a row with no file. An upload after the dump can leave a file with no row. A public object can still be accessible at its URL.

1. Choose one completed directory. Download `database.dump` and follow the [hosted restore](hosted-postgres.md#restoring-a-copy) through the second migration. Keep the app stopped.
2. Copy both prefixes into **empty, isolated** buckets. For example, with a writable `recovery` remote and the selected timestamp in `COPY`, run `rclone copy "vault:myapp-backups/daily/$COPY/private" recovery:myapp` and the same for `public` to `recovery:myapp-public`. For a changed endpoint or bucket, update both store references as in [moving storage](../features/storage.md#moving-to-another-storage). Keep public access off until verification.
3. Compare `ub.files.path` and every non-null `ub.files.thumbnail_path` per store with the copied objects. Recover missing objects from an older copy or version. Quarantine extras and check `ub.deleted_files` before removing anything. Check public content types and download representative files.
4. Review the [restored queue](#before-restarting-workers), then start the app and check sign-in and reads before switching traffic.

## A local database before db-reset

From the project's `unobase` folder with the services running, stop the app and workers. Save the dump outside the project. Choose a fresh filename. These commands avoid redirecting binary data through your shell.

```bash
npx unobase compose exec -T postgres pg_dump --format=custom --file=/tmp/local.dump
npx unobase compose cp postgres:/tmp/local.dump ../../local.dump
npx unobase compose cp ../../local.dump postgres:/tmp/check.dump
npx unobase compose exec -T postgres pg_restore --list /tmp/check.dump
```

Copy the whole `storage.local.path` folder, including `public`, elsewhere too. If using local S3, copy both buckets. Check that you can read the saved copies. Stop here if you only need a backup.

To restore, use the original project's `unobase` folder with the same settings and migration version. Verify the project and the backup first. **`db-reset` deletes the database and storage volumes and any local uploads under `data/`.** Keep the app and workers stopped while `up` recreates the roles and tables and you restore the dump.

```bash
npx unobase db-reset
npx unobase up
npx unobase compose cp ../../local.dump postgres:/tmp/local.dump
npx unobase compose exec -T postgres sh -ec 'pg_restore --dbname "$PGDATABASE" --clean --if-exists --no-owner --single-transaction /tmp/local.dump'
npx unobase migrate
```

Restore the file copies and review queued jobs before starting the backend. Keep the original backup until you have checked your data.
