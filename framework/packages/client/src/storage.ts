import type { CallOptions, RequestBody } from './client.js';

export interface StoredFile {
  id: string;
  name: string;
  size: number;
  contentType: string;
  /** Where it is in the storage: a public file is at `publicUrl(path)`. Save the id or the path, never a URL. */
  path: string;
  /** Anyone can read it, without logging in, at {@link StorageApi.publicUrl}. */
  public: boolean;
  bucket?: string;
  thumbnailPath?: string;
  /** When it was sent, in ISO 8601: `new Date(createdAt)`. */
  createdAt: string;
}

export interface UploadOptions extends CallOptions {
  /** A named bucket determines visibility and upload rules. Omit public when using it. */
  bucket?: string;
  /** The file name; required for a Blob that is not a File. */
  name?: string;
  /** Anyone can read it, without logging in (e.g. a profile picture). Default `false`. */
  public?: boolean;
}

/** What StorageApi needs from the client. */
interface Transport {
  /** Where public files are read from (ClientOptions.storageUrl). */
  readonly storageUrl: string;
  readonly backendUrl: string;
  request<T>(method: string, path: string, body?: RequestBody, options?: CallOptions): Promise<T>;
  send(method: string, path: string, body?: RequestBody, options?: CallOptions): Promise<Response>;
}

export class StorageApi {
  readonly #client: Transport;

  constructor(client: Transport) {
    this.#client = client;
  }

  /**
   * Uploads a file: private, or public with `{ public: true }` (then shown with {@link publicUrl}). The second
   * argument may be the name alone (required for a Blob that is not a File).
   */
  upload(file: Blob, options?: string | UploadOptions): Promise<StoredFile> {
    const { name, bucket, public: isPublic, signal }: UploadOptions = typeof options === 'string' ? { name: options } : (options ?? {});
    const form = new FormData();
    const fileName = name ?? (isNamed(file) ? file.name : 'file');
    form.append('file', file, fileName);
    if (bucket !== undefined) {
      if (isPublic !== undefined) throw new TypeError('The bucket determines visibility');
      form.append('bucket', bucket);
    }
    if (isPublic) form.append('public', 'true');
    return this.#client.request<StoredFile>('POST', '/api/storage/files', form, { signal });
  }

  /**
   * The URL of a public file, for an `<img src>` or a link: read straight from the storage when `storageUrl` is
   * set (no backend, no login), otherwise from the backend.
   */
  publicUrl(path: string): string {
    return `${this.#client.storageUrl}/${path.split('/').map(encodeURIComponent).join('/')}`;
  }

  /** Anyone with the link can download this private file for up to 15 minutes. Replaces its previous link. */
  async temporaryUrl(id: string, options?: CallOptions): Promise<string> {
    const { path } = await this.#client.request<{ path: string }>(
      'POST', `/api/storage/files/${encodeURIComponent(id)}/share`, undefined, options,
    );
    return this.#client.backendUrl + path;
  }

  /** My files, newest first. */
  list(options?: CallOptions): Promise<StoredFile[]> {
    return this.#client.request<StoredFile[]>('GET', '/api/storage/files', undefined, options);
  }

  /** Downloads one of my files (public or not). */
  async download(id: string, options?: CallOptions): Promise<Blob> {
    return (await this.#client.send('GET', `/api/storage/files/${encodeURIComponent(id)}`, undefined, options)).blob();
  }

  delete(id: string, options?: CallOptions): Promise<void> {
    return this.#client.request<void>('DELETE', `/api/storage/files/${encodeURIComponent(id)}`, undefined, options);
  }
}

function isNamed(file: Blob): file is Blob & { name: string } {
  const name = (file as { name?: unknown }).name;
  return typeof name === 'string' && name !== '';
}
