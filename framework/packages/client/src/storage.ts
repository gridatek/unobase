import type { CallOptions, RequestBody, SendOptions } from './client.js';
import { UnobaseError } from './errors.js';

/** What the backend keeps of a large file at a time (docs/features/storage.md, "Large files"): a cut loses that much at most. */
const PART_SIZE = 8 * 1024 * 1024;
/** Seconds before each new try, about five minutes in all; from the start again once a part has arrived. */
const WAITS = [1, 2, 4, 8, 15, 30, 30, 30, 30, 30, 30, 30, 30, 30];
/** For one part: a connection that is gone may never say it. The backend's server doesn't wait longer either. */
const PART_TIMEOUT_MS = 5 * 60_000;

export interface StoredFile {
  id: string;
  name: string;
  size: number;
  contentType: string;
  /** Where it is in the storage: a public file is at `publicUrl(path)`. Save the id or the path, never a URL. */
  path: string;
  /** Anyone can read it, without logging in, at url. */
  public: boolean;
  bucket?: string;
  /** Ready to use as an image source or a link. Absent for private files. */
  url?: string;
  thumbnailPath?: string;
  /** Present when a public image has a smaller version. */
  thumbnailUrl?: string;
  /** When it was sent, in ISO 8601: `new Date(createdAt)`. */
  createdAt: string;
}

/** The newest 100 files, or those from `before` on. */
export interface StoredFiles {
  files: StoredFile[];
  /** For the older ones: `list({ before: older })`. `null`: these are the last. */
  older: string | null;
}

export interface ListOptions extends CallOptions {
  /** The `older` of the answer before, as it is. Without it, or `null`: the newest files. */
  before?: string | null;
}

export interface UploadOptions extends CallOptions {
  /** A named bucket determines visibility and upload rules. Omit public when using it. */
  bucket?: string;
  /** The file name; required for a Blob that is not a File. */
  name?: string;
  /** Anyone can read it, without logging in (e.g. a profile picture). Default `false`. */
  public?: boolean;
  /** The bytes that have arrived, and the file's: after each part of 8 MB, and at the end. */
  onProgress?: (sent: number, total: number) => void;
}

/** What StorageApi needs from the client. */
interface Transport {
  /** Where public files are read from (ClientOptions.storageUrl). */
  readonly storageUrl: string;
  request<T>(method: string, path: string, body?: RequestBody, options?: CallOptions): Promise<T>;
  send(method: string, path: string, body?: RequestBody, options?: SendOptions): Promise<Response>;
}

export class StorageApi {
  readonly #client: Transport;

  constructor(client: Transport) {
    this.#client = client;
  }

  /**
   * Uploads a file: private, or public with `{ public: true }` (then shown with {@link publicUrl}). The second
   * argument may be the name alone (required for a Blob that is not a File). Over 8 MB it goes in parts: after a cut it
   * goes on by itself, for up to five minutes without a connection.
   */
  upload(file: Blob, options?: string | UploadOptions): Promise<StoredFile> {
    const { name, bucket, public: isPublic, signal, onProgress }: UploadOptions = typeof options === 'string' ? { name: options } : (options ?? {});
    const fileName = name ?? (isNamed(file) ? file.name : 'file');
    if (bucket !== undefined && isPublic !== undefined) throw new TypeError('The bucket determines visibility');
    const fields = { ...(bucket !== undefined && { bucket }), ...(isPublic && { public: 'true' }) };
    const whole = async () => {
      const form = new FormData();
      form.append('file', file, fileName);
      for (const [field, value] of Object.entries(fields)) form.append(field, value);
      const stored = await this.#client.request<StoredFile>('POST', '/api/storage/files', form, { signal });
      onProgress?.(file.size, file.size);
      return stored;
    };
    if (file.size <= PART_SIZE) return whole();
    return this.#uploadInParts(file, { filename: fileName, filetype: file.type, ...fields }, { signal, onProgress }).catch((e: unknown) => {
      // Only the backend knows that the bucket converts its pictures, for which it needs them whole.
      if (e instanceof UnobaseError && e.code === 'image_bucket') return whole();
      throw e;
    });
  }

  /** The protocol of tus (https://tus.io). After an error that may pass, the backend says where the upload is. */
  async #uploadInParts(
    file: Blob,
    metadata: Record<string, string>,
    { signal, onProgress }: Pick<UploadOptions, 'signal' | 'onProgress'>,
  ): Promise<StoredFile> {
    const send = (method: string, path: string, headers: Record<string, string> = {}, body?: Blob) => {
      const limit = AbortSignal.timeout(PART_TIMEOUT_MS);
      return this.#client.send(method, path, body, {
        headers: { 'Tus-Resumable': '1.0.0', ...headers },
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
      });
    };
    let path: string | null = null;
    let offset = 0;
    /** After an error, only the backend knows what has arrived. */
    let ask = false;
    let told = 0;
    let failures = 0;
    try {
      for (;;) {
        try {
          if (path === null) {
            const about = Object.entries(metadata).map(([key, value]) => `${key} ${base64(value)}`).join(',');
            const created = await send('POST', '/api/storage/uploads', { 'Upload-Length': String(file.size), 'Upload-Metadata': about });
            path = created.headers.get('Location')!;
          }
          if (!ask && offset === file.size) return (await (await send('GET', path)).json()) as StoredFile;
          const headers = { 'Content-Type': 'application/offset+octet-stream', 'Upload-Offset': String(offset) };
          const answer = await (ask ? send('HEAD', path) : send('PATCH', path, headers, file.slice(offset, offset + PART_SIZE)));
          offset = Number(answer.headers.get('Upload-Offset'));
          ask = false;
        } catch (e) {
          if (signal?.aborted || !mayPass(e) || failures === WAITS.length) throw e;
          await sleep(WAITS[failures++]! * 1000, signal);
          ask = path !== null;
          continue;
        }
        if (offset > told) {
          failures = 0;
          onProgress?.((told = offset), file.size);
        }
      }
    } catch (e) {
      // Not kept for a day for nothing. Without a connection, it is.
      if (path !== null) void this.#client.send('DELETE', path, undefined, { headers: { 'Tus-Resumable': '1.0.0' } }).catch(() => {});
      throw e;
    }
  }

  /**
   * The URL of a public file, for an `<img src>` or a link: read straight from the storage when `storageUrl` is
   * set (no backend, no login), otherwise from the backend.
   */
  publicUrl(path: string): string {
    return `${this.#client.storageUrl}/${path.split('/').map(encodeURIComponent).join('/')}`;
  }

  /** My files, the newest first, 100 at a time: the older ones with `{ before: older }`. */
  list({ before, signal }: ListOptions = {}): Promise<StoredFiles> {
    const query = before ? `?before=${encodeURIComponent(before)}` : '';
    return this.#client.request<StoredFiles>('GET', `/api/storage/files${query}`, undefined, { signal });
  }

  /** Downloads one of my files (public or not), or a private one that its bucket's `authorize` lets me read. */
  async download(id: string, options?: CallOptions): Promise<Blob> {
    return (await this.#client.send('GET', `/api/storage/files/${encodeURIComponent(id)}`, undefined, options)).blob();
  }

  delete(id: string, options?: CallOptions): Promise<void> {
    return this.#client.request<void>('DELETE', `/api/storage/files/${encodeURIComponent(id)}`, undefined, options);
  }
}

/** No answer (`fetch`'s own error, or too long), a backend that restarts, or that got the part already. */
const mayPass = (e: unknown): boolean => !(e instanceof UnobaseError) || e.status >= 500 || [408, 409, 425, 429].includes(e.status);

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal!.reason as Error);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/** Of its UTF-8 bytes: `btoa` alone refuses `é`. */
const base64 = (text: string): string => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

function isNamed(file: Blob): file is Blob & { name: string } {
  const name = (file as { name?: unknown }).name;
  return typeof name === 'string' && name !== '';
}
