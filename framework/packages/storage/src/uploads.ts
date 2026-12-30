import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { ApiError, type Db } from '@unobase/core';
import { CONNECTION_WAIT_SECONDS, type Context, getCurrentUserOrThrow, inTurn, type Router, warnSeldom } from '@unobase/core/internal';

import type { Bucket } from './buckets.ts';
import { type FileStore, PART_SIZE } from './store.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION = '1.0.0';
/** The parts that wait for a slow storage are in memory: 128 MB at most. */
const MOST_WAITING = 16;

/** What the upload rules say of a file. */
export interface Accepted {
  bucket: Bucket;
  bucketName: string | null;
  isPublic: boolean;
  /** Where it goes. */
  target: FileStore;
  contentType: string;
}

export interface UploadOptions {
  stores: readonly FileStore[];
  /** The same rules as for a file sent whole: a refusal is thrown. */
  accept(c: Context, form: FormData, size: number, type: string): Accepted;
  /** One of the user's files, as the API answers it. */
  file(owner: string, id: string): Promise<object>;
}

interface UploadRow {
  id: string;
  size: number;
  received: number;
  store: string;
  multipart_id: string | null;
  done: boolean;
  expires_at: string;
}

const COLUMNS = `id, size, received, store, multipart_id, done, to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS expires_at`;

/**
 * Uploads in parts, which go on after a cut (docs/features/storage.md, "Large files"): the protocol of tus 1.0.0
 * (https://tus.io/protocols/resumable-upload), so that its clients work too.
 *
 * - `POST /api/storage/uploads`: a new one, of `Upload-Length` bytes; its address in `Location`
 * - `PATCH /api/storage/uploads/:id`: the bytes from `Upload-Offset` on. Every {@link PART_SIZE} is kept as it arrives
 * - `HEAD /api/storage/uploads/:id`: where it is, to go on from there
 * - `GET /api/storage/uploads/:id`: its file, once it is whole (Unobase's own: tus has none)
 * - `DELETE /api/storage/uploads/:id`: forget it
 */
export function uploadRoutes(app: Router, { sql }: Db, { stores, accept, file }: UploadOptions): void {
  /** The user's upload, and where it goes: 404 for another's, and one whose time is over. */
  const find = async (c: Context): Promise<{ upload: UploadRow; store: FileStore }> => {
    const owner = getCurrentUserOrThrow(c).id;
    const id = c.req.param('id');
    const [upload] = UUID.test(id)
      ? await sql.unsafe<UploadRow[]>(`SELECT ${COLUMNS} FROM ub.uploads WHERE id = $1 AND owner_id = $2 AND expires_at > now()`, [id, owner])
      : [];
    // Not in the storage of the configuration any more: it can't go on.
    const store = stores.find(({ place }) => place === upload?.store);
    if (!upload || !store) throw ApiError.notFound('Upload not found: its time is over, or it was cancelled');
    return { upload, store };
  };

  /** The file's row, once every part is there. Again if it failed: `HEAD` never says that a file is whole before. */
  const finish = async ({ upload, store }: { upload: UploadRow; store: FileStore }): Promise<void> => {
    if (upload.done || upload.received !== upload.size) return;
    await store.finish(upload.id, upload.multipart_id);
    await sql`
      WITH whole AS (UPDATE ub.uploads SET done = true WHERE id = ${upload.id} AND NOT done RETURNING *)
      INSERT INTO ub.files (id, owner_id, name, path, store, size, content_type, public, bucket, expires_at)
      SELECT id, owner_id, name, CAST(id AS text), store, size, content_type, public, bucket,
             CASE WHEN temporary THEN now() + interval '1 hour' END FROM whole`;
  };

  /** A part keeps its connection until the storage has it: half of them stay free for the rest when the storage is slow. */
  const most = Math.max(1, Math.floor(sql.options.max / 2));
  const turn = inTurn(most);
  /** Only complete parts count against the limit. Several PATCH requests can still be receiving bytes for one upload. */
  const busy = new Set<string>();
  const patches = new Map<string, Set<AbortController>>();
  const changed = () => new ApiError(409, 'conflict', 'The upload is busy or has changed. Check its offset with HEAD');
  const slow = () => {
    warnSeldom('slow-storage', 'Uploads in parts are refused for now (503): the storage is slow, and too many wait for it');
    return new ApiError(503, 'unavailable', 'The storage is slow: try again later');
  };
  /**
   * Both disk and S3 let a second write replace the same part. Lock only once the bytes have arrived, and let
   * competing requests get a conflict immediately. The new offset commits only if the write succeeds.
   */
  const write = ({ upload: { id, multipart_id }, store }: { upload: UploadRow; store: FileStore }, start: number, bytes: Uint8Array) =>
    sql.begin(async (tx) => {
      const [row] = await tx<{ expires_at: string }[]>`
        UPDATE ub.uploads SET received = ${start + bytes.length}, expires_at = now() + interval '1 day'
        WHERE id = (SELECT id FROM ub.uploads WHERE id = ${id} AND received = ${start} AND expires_at > now()
                    FOR UPDATE SKIP LOCKED)
        RETURNING expires_at`;
      if (!row) throw changed();
      await store.putPart(id, multipart_id, start, bytes);
      return row.expires_at;
    });
  /** Writes a part in its turn, and says until when its upload goes on. What nobody wants any more doesn't wait. */
  const keep = async (leave: AbortController, found: { upload: UploadRow; store: FileStore }, start: number, bytes: Uint8Array): Promise<string> => {
    const { id } = found.upload;
    leave.signal.throwIfAborted();
    if (busy.has(id)) throw changed();
    if (busy.size >= most + MOST_WAITING) throw slow();
    const timer = setTimeout(() => leave.abort(slow()), CONNECTION_WAIT_SECONDS * 1000);
    busy.add(id);
    try {
      return await turn(() => {
        clearTimeout(timer);
        return write(found, start, bytes);
      }, leave.signal);
    } finally {
      clearTimeout(timer);
      busy.delete(id);
    }
  };

  const expires = (at: string) => ({ 'Upload-Expires': new Date(at).toUTCString() });

  app.use('/api/storage/uploads/*', async (c, next) => {
    c.header('Tus-Resumable', VERSION);
    c.header('Cache-Control', 'no-store');
    // On another origin, an app reads only the headers named here.
    c.header('Access-Control-Expose-Headers', 'Location, Tus-Resumable, Tus-Version, Upload-Expires, Upload-Length, Upload-Offset');
    if (c.req.method !== 'GET' && c.req.header('Tus-Resumable') !== VERSION) {
      c.header('Tus-Version', VERSION);
      throw new ApiError(412, 'unsupported_version', `Tus-Resumable: ${VERSION} is expected`);
    }
    await next();
  });

  app.post('/api/storage/uploads', async (c) => {
    const owner = getCurrentUserOrThrow(c).id;
    const length = c.req.header('Upload-Length') ?? '';
    if (!/^\d{1,15}$/.test(length)) throw ApiError.badRequest('invalid_input', 'Upload-Length: the size of the file in bytes');
    const { filename = '', filetype = '', bucket: named, public: visibility } = metadata(c.req.header('Upload-Metadata') ?? '');
    const form = new FormData();
    if (named !== undefined) form.set('bucket', named);
    if (visibility !== undefined) form.set('public', visibility);
    const size = Number(length);
    const { bucket, bucketName, isPublic, target, contentType } = accept(c, form, size, filetype);
    if (bucket.image) {
      throw ApiError.badRequest('image_bucket', 'This bucket converts its pictures: send them whole (POST /api/storage/files)');
    }
    const id = randomUUID();
    const multipart = await target.begin(id, contentType);
    const [row] = await sql<{ expires_at: string }[]>`
      INSERT INTO ub.uploads (id, owner_id, name, size, content_type, public, bucket, temporary, store, multipart_id)
      VALUES (${id}, ${owner}, ${filename.trim() === '' ? id : filename}, ${size}, ${contentType}, ${isPublic}, ${bucketName},
              ${bucket.temporary ?? false}, ${target.place}, ${multipart})
      RETURNING expires_at`.catch(async (e: unknown) => {
      await target.delete(id, multipart).catch(() => undefined);
      throw e;
    });
    return c.body(null, 201, { Location: `/api/storage/uploads/${id}`, ...expires(row!.expires_at) });
  });

  app.get('/api/storage/uploads/:id', async (c) => {
    const found = await find(c);
    await finish(found);
    const { upload } = found;
    if (c.req.method === 'HEAD') {
      return c.body(null, 200, { 'Upload-Offset': String(upload.received), 'Upload-Length': String(upload.size), ...expires(upload.expires_at) });
    }
    if (upload.received !== upload.size) throw ApiError.notFound(`The file isn't whole yet: ${upload.received} of ${upload.size} bytes`);
    return c.json(await file(getCurrentUserOrThrow(c).id, upload.id));
  });

  const patch = async (c: Context, leave: AbortController) => {
    if (c.req.header('Content-Type') !== 'application/offset+octet-stream') {
      throw new ApiError(415, 'unsupported_type', 'Content-Type: application/offset+octet-stream is expected');
    }
    const found = await find(c);
    const { upload } = found;
    if (c.req.header('Upload-Offset') !== String(upload.received)) {
      throw new ApiError(409, 'conflict', `The upload is at ${upload.received} (HEAD says where)`);
    }
    const { size } = upload;
    let { received } = upload;
    const tooLong = () => new ApiError(413, 'payload_too_large', `More than the ${size} bytes of its Upload-Length`);
    if (received + Number(c.req.header('Content-Length') ?? 0) > size) throw tooLong();

    const kept = received;
    let left = 0;
    for await (const { bytes, whole } of parts(c.req.raw.body, size - received, tooLong)) {
      if (!whole) {
        left = bytes;
        break;
      }
      upload.expires_at = await keep(leave, found, received, bytes);
      received += bytes.length;
    }
    // Never "nothing kept" as a success: the client would send the same bytes for ever.
    if (left > 0 && received === kept) {
      throw ApiError.badRequest('invalid_part', `Send parts of ${PART_SIZE} bytes at least (chunkSize), but the last one`);
    }
    upload.received = received;
    await finish(found);
    return c.body(null, 204, { 'Upload-Offset': String(received), ...expires(upload.expires_at) });
  };

  app.on(['PATCH'], '/api/storage/uploads/:id', async (c) => {
    // Register before the lookup. DELETE can win during it, while bytes arrive, or between two parts.
    const id = c.req.param('id').toLowerCase();
    const requests = patches.get(id) ?? new Set<AbortController>();
    const leave = new AbortController();
    requests.add(leave);
    patches.set(id, requests);
    const { signal } = c.req.raw;
    const unwanted = () => leave.abort(changed());
    if (signal.aborted) unwanted();
    signal.addEventListener('abort', unwanted);
    try {
      return await patch(c, leave);
    } finally {
      signal.removeEventListener('abort', unwanted);
      requests.delete(leave);
      if (!requests.size) patches.delete(id);
    }
  });

  app.delete('/api/storage/uploads/:id', async (c) => {
    // A part is on its way to the storage: after it, without a connection that waits. A slow storage: later, or in a day.
    for (let tries = 0; tries < 30; tries++) {
      if (tries > 0) await sleep(100);
      const { upload } = await find(c);
      const { count } = await sql`
        DELETE FROM ub.uploads WHERE id = (SELECT id FROM ub.uploads WHERE id = ${upload.id} FOR UPDATE SKIP LOCKED)`;
      if (count > 0) {
        for (const request of patches.get(upload.id) ?? []) request.abort(changed());
        return c.body(null, 204); // its content: ub.keep_unfinished_uploads
      }
    }
    throw new ApiError(409, 'conflict', 'A part of the upload is still being written: cancel it again later');
  });
}

/** What follows in the body: parts of {@link PART_SIZE}, a smaller one at the end of the file, and how much was left over. */
async function* parts(
  body: ReadableStream<Uint8Array> | null,
  missing: number,
  tooLong: () => Error,
): AsyncGenerator<{ whole: true; bytes: Uint8Array } | { whole: false; bytes: number }> {
  let chunks: Uint8Array[] = [];
  let length = 0;
  for await (let chunk of received(body)) {
    while (chunk.length > 0) {
      const wanted = Math.min(PART_SIZE, missing) - length;
      if (wanted === 0) throw tooLong();
      chunks.push(chunk.subarray(0, wanted));
      length += Math.min(chunk.length, wanted);
      chunk = chunk.subarray(wanted);
      if (length < Math.min(PART_SIZE, missing)) continue;
      const bytes = Buffer.concat(chunks);
      missing -= length;
      // Before the part is written, which may take long: it isn't in memory twice.
      chunks = [];
      length = 0;
      yield { whole: true, bytes };
    }
  }
  if (length > 0) yield { whole: false, bytes: length };
}

/** The body as it arrives. Cut, it is the connection's end, not a failure of the backend. */
async function* received(body: ReadableStream<Uint8Array> | null): AsyncGenerator<Uint8Array> {
  const reader = body?.getReader();
  const cut = () => ApiError.badRequest('invalid_body', 'The part was not received whole');
  for (let next; (next = await reader?.read().catch(() => Promise.reject(cut()))) && !next.done; ) yield next.value;
}

/** `filename ZmlsbS5tcDQ=,public dHJ1ZQ==`: names, and their values in base64. */
function metadata(header: string): Record<string, string | undefined> {
  return Object.fromEntries(
    header
      .split(',')
      .map((pair) => pair.trim().split(/\s+/))
      .filter(([key]) => key)
      .map(([key, value = '']) => [key, Buffer.from(value, 'base64').toString('utf8')]),
  );
}
