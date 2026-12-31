import { randomUUID, timingSafeEqual } from 'node:crypto';

import { ApiError, type FeatureContext, type UnobaseConfig } from '@unobase/core';
import { BodyTooLargeError, type Context, filePlace, getCurrentUserOrThrow, hasRoleOrThrow, isRefusal, LIST_LIMIT, older, readFilePlace } from '@unobase/core/internal';

import { type BucketFile, picture, uploadBucket, type StoragePolicy } from './buckets.ts';
import type { ByteRange, FileStore } from './store.ts';
import { type Accepted, uploadRoutes } from './uploads.ts';

export interface StorageOptions {
  /** Private files. */
  store: FileStore;
  /** Public files: read by browsers straight from the storage, or from `/api/storage/public/<id>`. */
  publicStore: FileStore;
  config: Pick<UnobaseConfig['storage'], 'publicUrl' | 'maxFileSizeMb' | 'allowedTypes'>;
}

interface FileRow {
  id: string;
  owner_id: string | null;
  name: string;
  path: string;
  size: string;
  content_type: string;
  public: boolean;
  bucket: string | null;
  thumbnail_path: string | null;
  thumbnail_size: string | null;
  created_at: string;
}

const COLUMNS = `id, owner_id, name, path, size, content_type, public, bucket, thumbnail_path, thumbnail_size,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS created_at`;

/** A page of a user's files: their owner, then the place it starts from, or two nulls. Read in the order of their index. */
export const MY_FILES = `SELECT ${COLUMNS} FROM ub.files
  WHERE owner_id = $1 AND ($2::timestamptz IS NULL OR (ub.files.created_at, id) < ($2::timestamptz, $3::uuid))
  ORDER BY ub.files.created_at DESC, id DESC
  LIMIT ${LIST_LIMIT + 1}`;

/**
 * File storage. Files are private to the user who uploaded them, and to who their bucket's `authorize` lets in, unless
 * uploaded as public: then they go to the public store, where anyone can read them without the backend
 * (docs/features/storage.md).
 *
 * - `POST /api/storage/files` (multipart, field `file`, optional field `public=true`): upload
 * - `GET /api/storage/files`: my files, the newest 100, then the older ones (`?before=`)
 * - `GET /api/storage/files/:id`: download one of my files, or one its bucket lets me read
 * - `DELETE /api/storage/files/:id`: delete one of my files (its content: deleted-files.ts)
 * - `GET /api/storage/public/:path`: a public file, for anyone (open): for local storage, which has no web address
 * - `GET /api/storage/temporary/:id`: a file, for who has its link (open), made by `ub.temporary_url()`
 *
 * Any other file answers 404, so its existence is not revealed.
 */
export function storageRoutes(backend: FeatureContext, { store, publicStore, config }: StorageOptions, policy: StoragePolicy = {}): void {
  const { app, db } = backend;
  const maxBytes = config.maxFileSizeMb * 1024 * 1024;
  const tooLarge = () =>
    new ApiError(413, 'payload_too_large', `The file is too large (at most ${config.maxFileSizeMb} MB)`);
  const storeOf = (row: FileRow) => (row.public ? publicStore : store);

  /** Where a file goes, by its bucket; or why it is refused: its uploader, its size, its type. */
  const accept = (c: Context, form: FormData, size: number, type: string): Accepted => {
    if (size === 0) {
      throw ApiError.badRequest('empty_file', 'The file is empty');
    }
    if (size > maxBytes) {
      throw tooLarge();
    }
    const { bucket, name: bucketName } = uploadBucket(policy, form);
    if (bucket.role) hasRoleOrThrow(c, bucket.role);
    if (bucket.maxFileSizeMb && size > bucket.maxFileSizeMb * 1024 * 1024) {
      throw new ApiError(413, 'payload_too_large', `The file is too large (at most ${bucket.maxFileSizeMb} MB)`);
    }
    const contentType = mediaType(type);
    checkType(contentType, config.allowedTypes);
    if (bucket.allowedTypes) checkType(contentType, bucket.allowedTypes);
    const isPublic = bucket.public ?? publicField(form.get('public'));
    return { bucket, bucketName, isPublic, target: isPublic ? publicStore : store, contentType };
  };

  app.post('/api/storage/files', async (c) => {
    const owner = getCurrentUserOrThrow(c).id;
    // The whole request: the file plus the multipart framing and the other fields.
    const form = await c.req.formData(maxBytes + 1024 * 1024).catch((e: unknown) => {
      throw e instanceof BodyTooLargeError ? tooLarge() : e;
    });
    const file = form.get('file');
    if (!(file instanceof File)) {
      throw ApiError.badRequest('missing_file', 'A file is required (multipart field "file")');
    }
    const { bucket, bucketName, isPublic, target, contentType: declared } = accept(c, form, file.size, file.type);
    const id = randomUUID();
    const converted = bucket.image && await picture(file, bucket.image);
    const contentType = converted ? 'image/webp' : declared;
    const original = file.name.trim() === '' ? id : file.name;
    const name = converted ? original.replace(/\.[^.]*$/, '') + '.webp' : original;
    const thumb = converted?.thumbnail;
    const thumbnail = thumb ? randomUUID() : null;

    // Reserve both paths before writing either. A crash leaves the normal cleanup work behind.
    const [pending] = await db.sql<{ remove_at: string }[]>`
      INSERT INTO ub.deleted_files (path, store, remove_at)
      SELECT key, ${target.place}, now() + interval '1 hour'
      FROM (VALUES (${id}::text), (${thumbnail}::text)) paths(key) WHERE key IS NOT NULL
      RETURNING remove_at`;
    try {
      await target.put(id, converted?.main ?? file, contentType);
      if (thumb && thumbnail) await target.put(thumbnail, thumb, contentType);
    } catch (e) {
      await target.delete(id).catch(() => undefined);
      if (thumbnail) await target.delete(thumbnail).catch(() => undefined);
      throw e;
    }
    // Finalize together. If cleanup already took one reservation, schedule both objects for removal again.
    const [row] = await db.sql.unsafe<FileRow[]>(
      `WITH paths AS (SELECT key FROM (VALUES ($1::text), ($2::text)) paths(key) WHERE key IS NOT NULL),
       ready AS (SELECT path FROM ub.deleted_files WHERE path IN (SELECT key FROM paths) AND remove_at = $3 FOR UPDATE),
       complete AS (SELECT (SELECT count(*) FROM ready) = (SELECT count(*) FROM paths) AS ok),
       finished AS (DELETE FROM ub.deleted_files WHERE path IN (SELECT path FROM ready) AND (SELECT ok FROM complete)),
       late AS (
         INSERT INTO ub.deleted_files (path, store) SELECT key, $4 FROM paths WHERE NOT (SELECT ok FROM complete)
         ON CONFLICT (path) DO UPDATE SET remove_at = now())
       INSERT INTO ub.files (id, owner_id, name, path, store, size, content_type, public, bucket, expires_at, thumbnail_path, thumbnail_size)
       SELECT $1::text::uuid, $5, $6, $1, $4, $7, $8, $9, $10,
              CASE WHEN $11 THEN now() + interval '1 hour' END, $2, $12 FROM complete WHERE ok
       RETURNING ${COLUMNS}`,
      [id, thumbnail, pending!.remove_at, target.place, owner, name, converted?.main.length ?? file.size, contentType,
        isPublic, bucketName, bucket.temporary ?? false, thumb?.length ?? null],
    );
    if (!row) throw new Error(`The upload took more than an hour: its content is removed (${id})`);
    return c.json(view(row, config.publicUrl), 201);
  });

  app.get('/api/storage/files', async (c) => {
    const owner = getCurrentUserOrThrow(c).id;
    const [at, id] = readFilePlace(c.req.query('before'));
    const rows = await db.sql.unsafe<FileRow[]>(MY_FILES, [owner, at, id]);
    const files = rows.map(row => view(row, config.publicUrl));
    return c.json({ files: files.slice(0, LIST_LIMIT), older: older(files, filePlace) }, 200, PRIVATE_HEADERS);
  });

  app.get('/api/storage/files/:id', async (c) => {
    const row = await findReadable(backend, policy, getCurrentUserOrThrow(c).id, c.req.param('id'));
    return sendFile(c, storeOf(row), { path: row.path, size: Number(row.size), type: row.content_type }, {
      'Content-Disposition': contentDisposition(row.name),
      ...PRIVATE_HEADERS,
      ...SAFE_HEADERS,
    });
  });

  // Open (the feature's isOpen). Shown in pages (<img src>), from the backend's origin: the file can't run scripts there.
  // By path, like the public store's own addresses (<storage URL>/<path>, client.storage.publicUrl).
  app.get('/api/storage/public/:path', async (c) => {
    const [row] = await db.sql.unsafe<FileRow[]>(`SELECT ${COLUMNS} FROM ub.files WHERE (path = $1 OR thumbnail_path = $1) AND public`, [
      c.req.param('path'),
    ]);
    if (!row) {
      throw ApiError.notFound('File not found');
    }
    const path = c.req.param('path');
    const size = Number(path === row.thumbnail_path ? row.thumbnail_size : row.size);
    return sendFile(c, publicStore, { path, size, type: row.content_type }, PUBLIC_HEADERS);
  });

  // Open too. Sent as a download: a link in an email saves the file, and <img>, <video> and <audio> show it all the same.
  app.get('/api/storage/temporary/:id', async (c) => {
    const [id, until, signature] = [c.req.param('id'), c.req.query('until') ?? '', c.req.query('signature') ?? ''];
    const [row] = UUID.test(id) && /^\d{1,15}$/.test(until)
      ? await db.sql.unsafe<(FileRow & { signature: string })[]>(
          `SELECT ${COLUMNS}, ub.file_signature(id, $2::bigint) AS signature
           FROM ub.files WHERE id = $1 AND $2::bigint > extract(epoch FROM clock_timestamp())`, [id, until])
      : [];
    if (!row || !isSame(signature, row.signature)) {
      throw ApiError.notFound('File not found, or its link has expired');
    }
    return sendFile(c, storeOf(row), { path: row.path, size: Number(row.size), type: row.content_type }, {
      ...PUBLIC_HEADERS,
      // Revalidate the ETag on every reuse so deleting the file or rotating the key takes effect immediately.
      'Cache-Control': 'private, no-cache',
      'Content-Disposition': contentDisposition(row.name),
    });
  });

  app.delete('/api/storage/files/:id', async (c) => {
    const owner = getCurrentUserOrThrow(c).id;
    const id = c.req.param('id');
    if (!UUID.test(id)) throw ApiError.badRequest('invalid_input', 'Invalid file id');
    // Ownership can change while a product is being saved. Check it in the DELETE itself.
    const rows = await db.sql`DELETE FROM ub.files WHERE id = ${id} AND owner_id = ${owner} RETURNING id`;
    if (!rows.length) throw ApiError.notFound('File not found');
    return c.body(null, 204);
  });

  uploadRoutes(app, db, {
    stores: [store, publicStore],
    accept,
    async file(owner, id) {
      const [row] = await db.sql.unsafe<FileRow[]>(`SELECT ${COLUMNS} FROM ub.files WHERE id = $1 AND owner_id = $2`, [id, owner]);
      if (!row) throw ApiError.notFound('File not found');
      return view(row, config.publicUrl);
    },
  });
}

/**
 * A file's content: whole, only the part asked for (seeking in a video, a download that goes on), or nothing when the
 * browser has it already. HEAD has the headers of the whole file, and downloads nothing from the storage. A content that
 * the storage has lost is an error for all of them.
 */
async function sendFile(
  c: Context,
  store: FileStore,
  { path, size, type }: { path: string; size: number; type: string },
  headers: Readonly<Record<string, string>>,
): Promise<Response> {
  // What is at a path never changes: a new content has a new path.
  const etag = `"${path}"`;
  // On another origin, an app reads only the headers named here: on every answer, a 416 included.
  c.header('Access-Control-Expose-Headers', 'Accept-Ranges, Content-Range, ETag');
  const known = hasAlready(c.req.header('If-None-Match'), etag);
  if (known || c.req.method === 'HEAD') await store.head(path);
  if (known) return c.body(null, 304, { ...headers, ETag: etag });
  const all = { ...headers, ETag: etag, 'Accept-Ranges': 'bytes', 'Content-Type': type };
  if (c.req.method === 'HEAD') return c.body(null, 200, { ...all, 'Content-Length': String(size) });
  // `If-Range`: the part they have is of another file, so they need the whole of this one.
  const goesOn = [undefined, etag].includes(c.req.header('If-Range'));
  const range = goesOn ? rangeOf(c.req.header('Range'), size) : undefined;
  if (range === null) {
    c.header('Content-Range', `bytes */${size}`);
    throw new ApiError(416, 'range_not_satisfiable', `The file has only ${size} bytes`);
  }
  if (!range) return c.body(await store.get(path), 200, { ...all, 'Content-Length': String(size) });
  const { start, end } = range;
  return c.body(await store.get(path, range), 206, {
    ...all,
    'Content-Length': String(end - start + 1),
    'Content-Range': `bytes ${start}-${end}/${size}`,
  });
}

/** Whether `If-None-Match` names the file, `W/` or not: a proxy that compresses adds it. `*`, any file, is alone. */
function hasAlready(header = '', etag: string): boolean {
  return header.trim() === '*' || header.split(',').some((known) => known.trim().replace(/^W\//, '') === etag);
}

/**
 * The part a `Range` header asks for (`bytes=0-499`, `bytes=500-`, the last ones `bytes=-500`); null when the file ends
 * before it. Undefined for the whole file: no header, several parts, or not a range, which HTTP lets a server ignore.
 */
function rangeOf(header: string | undefined, size: number): ByteRange | null | undefined {
  const [, first = '', last = ''] = /^bytes=(\d*)-(\d*)$/i.exec(header ?? '') ?? [];
  if (first === '' && last === '') return undefined;
  if (first !== '' && last !== '' && Number(first) > Number(last)) return undefined;
  const start = first === '' ? Math.max(size - Number(last), 0) : Number(first);
  const end = first === '' || last === '' ? size - 1 : Math.min(Number(last), size - 1);
  return start <= end ? { start, end } : null;
}

/** Headers of what only its user may read: never kept by a shared cache, and apart by session. */
const PRIVATE_HEADERS = { 'Cache-Control': 'private', Vary: 'Cookie, Authorization' } as const;

/**
 * Headers of a file that someone else may have uploaded: never sniffed as another type, and sandboxed. An HTML or SVG
 * file can't run scripts on the backend's origin.
 */
const SAFE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
} as const;

/**
 * Headers of a public file served by the backend: cached by browsers and CDNs for a day (a file never changes; a
 * deleted one may still be seen until then).
 */
const PUBLIC_HEADERS = { 'Cache-Control': 'public, max-age=86400', ...SAFE_HEADERS } as const;

/** The multipart field `public`: absent (private), `true` or `false`. */
function publicField(value: unknown): boolean {
  if (value === null || value === 'false') return false;
  if (value === 'true') return true;
  throw ApiError.badRequest('invalid_input', 'The field "public" must be true or false');
}

/** Refuses a content type that storage.allowed-types doesn't list: 415 `unsupported_type`. */
function checkType(contentType: string, allowed: readonly string[]): void {
  if (!isAllowedType(contentType, allowed)) {
    throw new ApiError(
      415,
      'unsupported_type',
      `Files of type ${baseType(contentType)} are not accepted (accepted: ${allowed.join(', ')})`,
    );
  }
}

/** `image/png; x=y` is accepted by `image/png` or `image/*`; an empty list accepts any type. */
export function isAllowedType(contentType: string, allowed: readonly string[]): boolean {
  const type = baseType(contentType);
  return allowed.length === 0 || allowed.some((entry) => {
    const range = entry.toLowerCase();
    return range === type || (range.endsWith('/*') && type.startsWith(range.slice(0, -1)));
  });
}

function baseType(contentType: string): string {
  return contentType.split(';')[0]!.trim().toLowerCase();
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The user's own file, or one that its bucket's rule lets them read. */
async function findReadable(backend: FeatureContext, policy: StoragePolicy, user: string, id: string): Promise<FileRow> {
  if (!UUID.test(id)) {
    throw ApiError.badRequest('invalid_input', `Invalid file id: ${id}`);
  }
  const [row] = await backend.db.sql.unsafe<FileRow[]>(`SELECT ${COLUMNS} FROM ub.files WHERE id = $1`, [id]);
  if (!row || (row.owner_id !== user && !(await isLetIn(backend, policy, row)))) {
    throw ApiError.notFound('File not found');
  }
  return row;
}

async function isLetIn(backend: FeatureContext, { buckets }: StoragePolicy, row: FileRow): Promise<boolean> {
  // A public file has an address of its own, and may be the application's.
  if (row.public || row.owner_id === null || row.bucket === null || !Object.hasOwn(buckets ?? {}, row.bucket)) return false;
  const file: BucketFile = {
    id: row.id,
    name: row.name,
    size: Number(row.size),
    contentType: row.content_type,
    bucket: row.bucket,
    ownerId: row.owner_id,
    createdAt: isoTimestamp(row.created_at),
  };
  try {
    return (await buckets![row.bucket]!.authorize?.(file, backend)) === true;
  } catch (e) {
    if (isRefusal(e)) return false;
    // An answer the rule chose.
    if (e instanceof ApiError) throw e;
    // Its own mistake, not the caller's: PostgreSQL's code would make it a 4xx that names the project's tables.
    throw new Error(`Storage bucket "${row.bucket}": authorize failed: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
}

/** The JSON of a stored file: `size` a number, `createdAt` ISO 8601 in UTC. */
function view(row: FileRow, base: string) {
  return {
    id: row.id,
    name: row.name,
    size: Number(row.size),
    contentType: row.content_type,
    path: row.path,
    public: row.public,
    ...(row.bucket && { bucket: row.bucket }),
    ...(row.public && { url: `${base}/${row.path}` }),
    ...(row.thumbnail_path && { thumbnailPath: row.thumbnail_path }),
    ...(row.public && row.thumbnail_path && { thumbnailUrl: `${base}/${row.thumbnail_path}` }),
    createdAt: isoTimestamp(row.created_at),
  };
}

/** `2026-12-04T16:43:32.066100` (UTC, microseconds) to `2026-12-04T16:43:32.0661Z`, the API's format. */
function isoTimestamp(utc: string): string {
  return `${utc.replace(/\.?0+$/, '')}Z`;
}

/** Whether a signature is the right one, in the same time wherever it differs. */
function isSame(given: string, expected: string): boolean {
  const [a, b] = [Buffer.from(given), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The declared content type if it is a valid media type, otherwise `application/octet-stream`. */
function mediaType(value: string): string {
  return /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+(\s*;\s*[\w!#$&^.+-]+=("[^"\r\n]*"|[\w!#$&^.+-]+))*$/.test(value)
    ? value
    : 'application/octet-stream';
}

/**
 * `attachment; filename="…"`. Names with characters outside printable ASCII also get an RFC 5987 `filename*` with the
 * exact UTF-8 name, and an ASCII fallback (`_` for each other character).
 */
function contentDisposition(name: string): string {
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
