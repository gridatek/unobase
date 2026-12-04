import { randomUUID } from 'node:crypto';

import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import { type MonobaseEnv, requireUser } from '../context.ts';
import type { Db } from '../db.ts';
import { ApiError } from '../errors.ts';
import type { FileStore } from './store.ts';

/** Same limit as the Java backend (spring.servlet.multipart.max-file-size: 10MB). */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

interface FileRow {
  id: string;
  name: string;
  path: string;
  size: string;
  content_type: string;
  created_at: string;
}

const COLUMNS = `id, name, path, size, content_type,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS created_at`;

/**
 * Private file storage (StorageController.java): each file is accessible only by the user who uploaded it.
 *
 * - `POST /storage/files` (multipart, field `file`): upload
 * - `GET /storage/files`: list my files
 * - `GET /storage/files/:id`: download
 * - `DELETE /storage/files/:id`: delete
 *
 * Another user's file answers 404, so its existence is not revealed.
 */
export function storageRoutes(app: Hono<MonobaseEnv>, db: Db, store: FileStore): void {
  const limit = bodyLimit({
    maxSize: MAX_UPLOAD_BYTES,
    onError: () => {
      throw new ApiError(413, 'payload_too_large', `The file must be at most ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`);
    },
  });

  app.post('/storage/files', limit, async (c) => {
    const owner = requireUser(c).id;
    const body = await c.req.parseBody();
    const file = body['file'];
    if (!(file instanceof File)) {
      throw ApiError.badRequest('missing_file', 'A file is required (multipart field "file")');
    }
    if (file.size === 0) {
      throw ApiError.badRequest('empty_file', 'The file is empty');
    }
    const id = randomUUID();
    const name = file.name.trim() === '' ? id : file.name;
    const contentType = file.type || 'application/octet-stream';

    await store.put(id, new Uint8Array(await file.arrayBuffer()), contentType);
    try {
      const [row] = await db.sql.unsafe<FileRow[]>(
        `INSERT INTO storage.files (id, owner_id, name, path, size, content_type)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING ${COLUMNS}`,
        [id, owner, name, id, file.size, contentType],
      );
      return c.json(view(row!), 201);
    } catch (e) {
      await store.delete(id);
      throw e;
    }
  });

  app.get('/storage/files', async (c) => {
    const owner = requireUser(c).id;
    const rows = await db.sql.unsafe<FileRow[]>(
      `SELECT ${COLUMNS} FROM storage.files WHERE owner_id = $1 ORDER BY storage.files.created_at DESC`,
      [owner],
    );
    return c.json(rows.map(view));
  });

  app.get('/storage/files/:id', async (c) => {
    const row = await findOwned(db, requireUser(c).id, c.req.param('id'));
    return new Response(await store.get(row.path), {
      status: 200,
      headers: {
        'Content-Type': mediaType(row.content_type),
        'Content-Length': row.size,
        'Content-Disposition': contentDisposition(row.name),
      },
    });
  });

  app.delete('/storage/files/:id', async (c) => {
    const row = await findOwned(db, requireUser(c).id, c.req.param('id'));
    await db.sql`DELETE FROM storage.files WHERE id = ${row.id}`;
    await store.delete(row.path);
    return c.body(null, 204);
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function findOwned(db: Db, owner: string, id: string): Promise<FileRow> {
  if (!UUID.test(id)) {
    throw ApiError.badRequest('invalid_input', `Invalid file id: ${id}`);
  }
  const [row] = await db.sql.unsafe<FileRow[]>(`SELECT ${COLUMNS} FROM storage.files WHERE id = $1 AND owner_id = $2`, [
    id,
    owner,
  ]);
  if (!row) {
    throw ApiError.notFound('File not found');
  }
  return row;
}

/** The JSON of a stored file, the same as the Java backend's: `size` a number, `createdAt` ISO 8601 in UTC. */
function view(row: FileRow) {
  return {
    id: row.id,
    name: row.name,
    size: Number(row.size),
    contentType: row.content_type,
    createdAt: isoTimestamp(row.created_at),
  };
}

/** `2026-12-04T16:43:32.066100` (UTC, microseconds) to `2026-12-04T16:43:32.0661Z`, like Java's OffsetDateTime. */
export function isoTimestamp(utc: string): string {
  return `${utc.replace(/\.?0+$/, '')}Z`;
}

/** The stored content type if it is a valid media type, otherwise `application/octet-stream`. */
export function mediaType(value: string): string {
  return /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+(\s*;\s*[\w!#$&^.+-]+=("[^"\r\n]*"|[\w!#$&^.+-]+))*$/.test(value)
    ? value
    : 'application/octet-stream';
}

/**
 * `attachment; filename="…"`. Names with characters outside printable ASCII also get an RFC 5987 `filename*` with the
 * exact UTF-8 name, and an ASCII fallback (`_` for each other character).
 */
export function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/gu, '_').replace(/["\\]/g, (ch) => `\\${ch}`);
  if (/^[\x20-\x7e]*$/.test(name)) {
    return `attachment; filename="${ascii}"`;
  }
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
