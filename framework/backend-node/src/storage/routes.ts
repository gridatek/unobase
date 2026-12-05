import { randomUUID } from 'node:crypto';

import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import { type UnobaseEnv, requireUser } from '../context.ts';
import type { Db } from '../db.ts';
import { ApiError } from '../errors.ts';
import type { FileStore } from './store.ts';

/** Upload limits (UB_STORAGE_MAX_FILE_SIZE_MB, UB_STORAGE_ALLOWED_TYPES), the same as the Java backend's. */
export interface StorageLimits {
  /** At most this many MB per file. */
  maxFileSizeMb: number;
  /** Accepted content types, `type/subtype` or `type/*`; empty: any. */
  allowedTypes: string[];
}

export interface StorageOptions {
  /** Private files. */
  store: FileStore;
  /** Public files: read by browsers straight from the storage, or from `/storage/public/<id>`. */
  publicStore: FileStore;
  limits: StorageLimits;
}

interface FileRow {
  id: string;
  name: string;
  path: string;
  size: string;
  content_type: string;
  public: boolean;
  created_at: string;
}

const COLUMNS = `id, name, path, size, content_type, public,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS created_at`;

/**
 * File storage (StorageController.java). Files are private to the user who uploaded them, unless uploaded as public:
 * then they go to the public store, where anyone can read them without the backend (docs/storage.md).
 *
 * - `POST /storage/files` (multipart, field `file`, optional field `public=true`): upload
 * - `GET /storage/files`: list my files
 * - `GET /storage/files/:id`: download one of my files
 * - `DELETE /storage/files/:id`: delete one of my files
 * - `GET /storage/public/:path`: a public file, for anyone (open): for local storage, which has no web address
 *
 * Another user's file answers 404, so its existence is not revealed.
 */
export function storageRoutes(app: Hono<UnobaseEnv>, db: Db, { store, publicStore, limits }: StorageOptions): void {
  const maxBytes = limits.maxFileSizeMb * 1024 * 1024;
  const tooLarge = () =>
    new ApiError(413, 'payload_too_large', `The file is too large (at most ${limits.maxFileSizeMb} MB)`);
  // The whole request: the file plus the multipart framing and the other fields.
  const limit = bodyLimit({
    maxSize: maxBytes + 1024 * 1024,
    onError: () => {
      throw tooLarge();
    },
  });
  const storeOf = (row: FileRow) => (row.public ? publicStore : store);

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
    if (file.size > maxBytes) {
      throw tooLarge();
    }
    const contentType = file.type || 'application/octet-stream';
    checkType(contentType, limits.allowedTypes);
    const isPublic = publicField(body['public']);
    const target = isPublic ? publicStore : store;
    const id = randomUUID();
    const name = file.name.trim() === '' ? id : file.name;

    await target.put(id, new Uint8Array(await file.arrayBuffer()), contentType);
    try {
      const [row] = await db.sql.unsafe<FileRow[]>(
        `INSERT INTO ub_storage.files (id, owner_id, name, path, size, content_type, public)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING ${COLUMNS}`,
        [id, owner, name, id, file.size, contentType, isPublic],
      );
      return c.json(view(row!), 201);
    } catch (e) {
      await target.delete(id);
      throw e;
    }
  });

  app.get('/storage/files', async (c) => {
    const owner = requireUser(c).id;
    const rows = await db.sql.unsafe<FileRow[]>(
      `SELECT ${COLUMNS} FROM ub_storage.files WHERE owner_id = $1 ORDER BY ub_storage.files.created_at DESC`,
      [owner],
    );
    return c.json(rows.map(view));
  });

  app.get('/storage/files/:id', async (c) => {
    const row = await findOwned(db, requireUser(c).id, c.req.param('id'));
    return new Response(await storeOf(row).get(row.path), {
      status: 200,
      headers: {
        'Content-Type': mediaType(row.content_type),
        'Content-Length': row.size,
        'Content-Disposition': contentDisposition(row.name),
      },
    });
  });

  // Open (isOpenPath). Shown in pages (<img src>), from the backend's origin: the file can't run scripts there.
  // By path, like the public store's own addresses (<storage URL>/<path>, client.storage.publicUrl).
  app.get('/storage/public/:path', async (c) => {
    const [row] = await db.sql.unsafe<FileRow[]>(`SELECT ${COLUMNS} FROM ub_storage.files WHERE path = $1 AND public`, [
      c.req.param('path'),
    ]);
    if (!row) {
      throw ApiError.notFound('File not found');
    }
    return new Response(await publicStore.get(row.path), {
      status: 200,
      headers: { 'Content-Type': mediaType(row.content_type), 'Content-Length': row.size, ...PUBLIC_HEADERS },
    });
  });

  app.delete('/storage/files/:id', async (c) => {
    const row = await findOwned(db, requireUser(c).id, c.req.param('id'));
    await db.sql`DELETE FROM ub_storage.files WHERE id = ${row.id}`;
    await storeOf(row).delete(row.path);
    return c.body(null, 204);
  });
}

/**
 * Headers of a public file served by the backend: cached by browsers and CDNs for a day (a file never changes; a
 * deleted one may still be seen until then), never sniffed as another type, and sandboxed: an uploaded HTML or SVG
 * file can't run scripts on the backend's origin.
 */
export const PUBLIC_HEADERS = {
  'Cache-Control': 'public, max-age=86400',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
} as const;

/** The multipart field `public`: absent (private), `true` or `false`. */
function publicField(value: unknown): boolean {
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
  throw ApiError.badRequest('invalid_input', 'The field "public" must be true or false');
}

/** Refuses a content type that UB_STORAGE_ALLOWED_TYPES doesn't list: 415 `unsupported_type`. */
function checkType(contentType: string, allowed: string[]): void {
  if (!isAllowedType(contentType, allowed)) {
    throw new ApiError(
      415,
      'unsupported_type',
      `Files of type ${baseType(contentType)} are not accepted (accepted: ${allowed.join(', ')})`,
    );
  }
}

/** `image/png; x=y` is accepted by `image/png` or `image/*`; an empty list accepts any type. */
export function isAllowedType(contentType: string, allowed: string[]): boolean {
  const type = baseType(contentType);
  return (
    allowed.length === 0 ||
    allowed.some((entry) => entry === type || (entry.endsWith('/*') && type.startsWith(entry.slice(0, -1))))
  );
}

function baseType(contentType: string): string {
  return contentType.split(';')[0]!.trim().toLowerCase();
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function findOwned(db: Db, owner: string, id: string): Promise<FileRow> {
  if (!UUID.test(id)) {
    throw ApiError.badRequest('invalid_input', `Invalid file id: ${id}`);
  }
  const [row] = await db.sql.unsafe<FileRow[]>(
    `SELECT ${COLUMNS} FROM ub_storage.files WHERE id = $1 AND owner_id = $2`,
    [id, owner],
  );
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
    path: row.path,
    public: row.public,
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
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
