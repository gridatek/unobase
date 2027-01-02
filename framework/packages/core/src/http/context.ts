import type { CurrentUser } from '../context.ts';
import { ApiError } from '../errors.ts';

/**
 * What the backend knows of a request's caller, once the session is read: the user (or null), and what SQL needs to know
 * of the session. The framework adapters (`@unobase/hono`, `@unobase/express`, `@unobase/fastify`) put it on their own
 * request, for the project's routes.
 */
export interface RequestState {
  user: CurrentUser | null;
  /** The browser's address, for the limits of a visitor. None: not a request (a realtime message). */
  address?: () => string;
  /** What was asked for (`POST /api/orders`), and its `Idempotency-Key` if it has one. None: a request that only reads. */
  sent?: () => { to: string; key: string | undefined };
  /** The request's session passed a second step: a two-factor code or a passkey (docs/auth/two-factor.md). */
  twoFactorPassed: boolean;
  /** One of the user's roles requires a second step that the session hasn't passed. */
  twoFactorMissing: boolean;
  /** External mode (docs/auth/external-auth.md): the token's roles, for SQL. Null in default mode. */
  tokenRoles: string[] | null;
  /** The id of the admin who is acting as the user (docs/features/admin.md), or null. */
  impersonatedBy: string | null;
  /** The request's number, in its answer and in the log. None: not a request (a realtime message). */
  requestId?: string;
}

/** What a response's body can be. */
export type BodyInit = ConstructorParameters<typeof Response>[0];
/** What response headers can be given as. */
export type HeadersInit = ConstructorParameters<typeof Headers>[0];

/** The request's body is larger than allowed: `max-body-size-kb`, or the limit of a function or of files. */
export class BodyTooLargeError extends ApiError {
  constructor(maxBytes: number) {
    super(413, 'payload_too_large', `The request body is too large (at most ${Math.floor(maxBytes / 1024)} KB)`);
    this.name = 'BodyTooLargeError';
  }
}

/** The request, as the framework's routes read it: on the web's standard `Request`. */
export class RequestReader {
  readonly raw: Request;
  readonly url: URL;
  /** The path, as sent (not decoded): `/api/rpc/hello`. */
  readonly path: string;
  readonly method: string;
  /** The address as it was sent, before `URL` cleaned it (`/a/./b`), when the adapter gives it. */
  readonly sent: string | undefined;
  /** The route's parameters (`:id`), set by the router. */
  params: Record<string, string> = {};
  /** The largest body read, in bytes (`max-body-size-kb`). */
  readonly maxBytes: number;
  #bytes: Promise<Uint8Array> | undefined;

  constructor(raw: Request, maxBytes: number, sent?: string) {
    this.raw = raw;
    this.maxBytes = maxBytes;
    this.sent = sent;
    this.url = new URL(raw.url);
    this.path = this.url.pathname;
    this.method = raw.method.toUpperCase();
  }

  /** A route parameter, decoded: `c.req.param('id')` for `/api/storage/files/:id`. */
  param(name: string): string {
    return this.params[name] ?? '';
  }

  /** A query parameter, or undefined. */
  query(name: string): string | undefined {
    return this.url.searchParams.get(name) ?? undefined;
  }

  /** A request header, or undefined. */
  header(name: string): string | undefined {
    return this.raw.headers.get(name) ?? undefined;
  }

  /**
   * The body, read once (later reads use it again). Past `maxBytes` (the request's limit, or the function's own): a
   * {@link BodyTooLargeError}, before reading it when its `Content-Length` says so.
   */
  bytes(maxBytes = this.maxBytes): Promise<Uint8Array> {
    this.#bytes ??= this.#announces(maxBytes) ?? readBody(this.raw.body, maxBytes);
    return this.#bytes;
  }

  /** A refusal when `Content-Length` is over the limit, else null. */
  #announces(maxBytes: number): Promise<never> | null {
    return Number(this.header('Content-Length')) > maxBytes ? Promise.reject(new BodyTooLargeError(maxBytes)) : null;
  }

  async text(maxBytes = this.maxBytes): Promise<string> {
    return new TextDecoder().decode(await this.bytes(maxBytes));
  }

  /** The body as JSON: a `SyntaxError` if it isn't. */
  async json<T = unknown>(): Promise<T> {
    return JSON.parse(await this.text()) as T;
  }

  /** A form's fields (multipart or URL-encoded): text or files, the last value of a repeated field. Else empty. */
  async parseBody(): Promise<Record<string, string | File>> {
    const type = this.header('Content-Type') ?? '';
    if (!type.startsWith('multipart/form-data') && !type.startsWith('application/x-www-form-urlencoded')) return {};
    const bytes = await this.bytes();
    const form = await new Response(bytes as BodyInit, { headers: { 'Content-Type': type } }).formData();
    const fields: Record<string, string | File> = {};
    for (const [name, value] of form) fields[name] = value;
    return fields;
  }

  /**
   * A multipart form with files, else an empty one. Straight from the request, which can't be read again: from
   * {@link bytes}, the files would be in memory twice. Past `maxBytes`: a {@link BodyTooLargeError}.
   */
  async formData(maxBytes: number): Promise<FormData> {
    const type = this.header('Content-Type') ?? '';
    if (!this.raw.body || !type.startsWith('multipart/form-data')) return new FormData();
    await this.#announces(maxBytes);
    const body = limited(this.raw.body, maxBytes);
    try {
      return await new Response(body.stream, { headers: { 'Content-Type': type } }).formData();
    } catch {
      throw body.tooLarge() ?? ApiError.badRequest('invalid_body', 'The form was not received whole');
    }
  }
}

/** The same bytes, broken off past `maxBytes`: `tooLarge()` is then the error. */
function limited(stream: ReadableStream<Uint8Array>, maxBytes: number) {
  const reader = stream.getReader();
  let size = 0;
  let error: BodyTooLargeError | null = null;
  return {
    tooLarge: () => error,
    stream: new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        size += value.byteLength;
        if (size > maxBytes) {
          void drop(reader);
          throw (error = new BodyTooLargeError(maxBytes));
        }
        controller.enqueue(value);
      },
      cancel: (reason) => reader.cancel(reason),
    }),
  };
}

async function readBody(stream: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<Uint8Array> {
  if (!stream) return new Uint8Array();
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      void drop(reader);
      throw new BodyTooLargeError(maxBytes);
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/**
 * Reads the rest without keeping it, as Node does for a body nobody reads: cancelling would close the connection before
 * the client gets its answer.
 */
async function drop(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  try {
    while (!(await reader.read()).done);
  } catch {
    // The client is gone.
  }
}

/**
 * A request as the framework's routes and middleware see it: the request, who is calling, and the headers to add to
 * the response (CORS, cookies), whichever route answers.
 */
export class Context implements RequestState {
  readonly req: RequestReader;
  readonly state: RequestState = {
    user: null,
    twoFactorPassed: false,
    twoFactorMissing: false,
    tokenRoles: null,
    impersonatedBy: null,
  };
  /** The caller's IP address, as the adapter knows it. */
  readonly remoteAddress: string | undefined;
  /** Headers for the response, set before it exists (`c.header`): added to whichever response is returned. */
  readonly headers = new Headers();
  /** The response, once a route answered: middleware may change its headers after `next()`. */
  res: Response | undefined;
  /** The route that answers, as its pattern: `/api/storage/files/:id`. */
  route: string | undefined;

  constructor(request: Request, maxBodyBytes: number, remoteAddress?: string, sent?: string) {
    this.req = new RequestReader(request, maxBodyBytes, sent);
    this.remoteAddress = remoteAddress;
  }

  get user(): CurrentUser | null {
    return this.state.user;
  }

  get twoFactorPassed(): boolean {
    return this.state.twoFactorPassed;
  }

  get twoFactorMissing(): boolean {
    return this.state.twoFactorMissing;
  }

  get tokenRoles(): string[] | null {
    return this.state.tokenRoles;
  }

  get impersonatedBy(): string | null {
    return this.state.impersonatedBy;
  }

  get<K extends keyof RequestState>(key: K): RequestState[K] {
    return this.state[key];
  }

  /** Sets a response header (or adds one, with `append`), for whichever response is returned. */
  header(name: string, value: string, options: { append?: boolean } = {}): void {
    if (options.append) this.headers.append(name, value);
    else this.headers.set(name, value);
  }

  json(data: unknown, status = 200, headers?: HeadersInit): Response {
    return this.#respond(JSON.stringify(data), status, headers, 'application/json');
  }

  body(data: BodyInit | null, status = 200, headers?: HeadersInit): Response {
    return this.#respond(data, status, headers);
  }

  html(html: string, status = 200): Response {
    return this.#respond(html, status, undefined, 'text/html; charset=UTF-8');
  }

  redirect(location: string, status: 301 | 302 | 303 | 307 | 308 = 302): Response {
    return new Response(null, { status, headers: { Location: location } });
  }

  newResponse(body: BodyInit | null, init?: ResponseInit): Response {
    return new Response(body, init);
  }

  #respond(body: BodyInit | null, status: number, headers: HeadersInit | undefined, type?: string): Response {
    const all = new Headers(headers);
    if (type && !all.has('Content-Type')) all.set('Content-Type', type);
    return new Response(body, { status, headers: all });
  }
}

/**
 * The response with the context's headers added (they win, but for the type and length of the body; cookies add up).
 * Its headers can be changed afterwards.
 */
export function withContextHeaders(response: Response, headers: Headers): Response {
  const merged = new Response(response.body, response);
  for (const [name, value] of headers) {
    if (name === 'set-cookie') continue;
    if ((name === 'content-type' || name === 'content-length') && merged.headers.has(name)) continue;
    merged.headers.set(name, name === 'vary' ? mergeVary(merged.headers.get(name), value) : value);
  }
  for (const cookie of headers.getSetCookie()) merged.headers.append('Set-Cookie', cookie);
  return merged;
}

/** The names of two `Vary` headers, each once. */
export function mergeVary(own: string | null | undefined, more: string): string {
  const names = `${own ?? ''},${more}`.split(',').map((name) => name.trim()).filter(Boolean);
  return names.filter((name, i) => names.findIndex((other) => other.toLowerCase() === name.toLowerCase()) === i).join(', ');
}
