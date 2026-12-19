import type { CurrentUser } from '../context.ts';
import { ApiError } from '../errors.ts';
import { peekNodeBody } from './node.ts';

/**
 * What the backend knows of a request's caller, once the session is read: the user (or null), and what SQL needs to know
 * of the session. The framework adapters (`@unobase/hono`, `@unobase/express`, `@unobase/fastify`) put it on their own
 * request, for the project's routes.
 */
export interface RequestState {
  user: CurrentUser | null;
  /** The request's session passed a second step: a two-factor code or a passkey (docs/auth/two-factor.md). */
  twoFactorPassed: boolean;
  /** External mode (docs/auth/external-auth.md): the token's roles, for SQL. Null in default mode. */
  tokenRoles: string[] | null;
}

/** What a response's body can be. */
export type BodyInit = ConstructorParameters<typeof Response>[0];
/** What response headers can be given as. */
export type HeadersInit = ConstructorParameters<typeof Headers>[0];

/** The request's body is larger than allowed (see {@link Context.req}'s `bytes`). */
export class BodyTooLargeError extends Error {
  constructor() {
    super('The request body is too large');
    this.name = 'BodyTooLargeError';
  }
}

/** The request, as the framework's routes read it: on the web's standard `Request`. */
export class RequestReader {
  readonly raw: Request;
  readonly url: URL;
  /** The path, as sent (not decoded): `/rpc/hello`. */
  readonly path: string;
  readonly method: string;
  /** The address as it was sent, before `URL` cleaned it (`/a/./b`), when the adapter gives it. */
  readonly sent: string | undefined;
  /** The route's parameters (`:id`), set by the router. */
  params: Record<string, string> = {};
  #bytes: Promise<Uint8Array> | undefined;
  #peeked: Promise<Uint8Array> | undefined;

  constructor(raw: Request, sent?: string) {
    this.raw = raw;
    this.sent = sent;
    this.url = new URL(raw.url);
    this.path = this.url.pathname;
    this.method = raw.method.toUpperCase();
  }

  /** A route parameter, decoded: `c.req.param('id')` for `/storage/files/:id`. */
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
   * The body, read once (later reads use it again). With `maxSize`: a {@link BodyTooLargeError} past that many bytes,
   * without reading further.
   */
  bytes(maxSize?: number): Promise<Uint8Array> {
    this.#bytes ??= readBody(this.raw, maxSize);
    return this.#bytes;
  }

  /** The body, left whole for the project's app, which reads it as usual. */
  peek(): Promise<Uint8Array> {
    this.#peeked ??=
      peekNodeBody(this.raw) ??
      this.raw
        .clone()
        .arrayBuffer()
        .then(
          (buffer) => new Uint8Array(buffer),
          () => Promise.reject(ApiError.badRequest('invalid_body', 'The request body was not received whole')),
        );
    return this.#peeked;
  }

  async text(): Promise<string> {
    return new TextDecoder().decode(await this.bytes());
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
}

async function readBody(request: Request, maxSize: number | undefined): Promise<Uint8Array> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (maxSize !== undefined && size > maxSize) {
      await reader.cancel().catch(() => {});
      throw new BodyTooLargeError();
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
 * A request as the framework's routes and middleware see it: the request, who is calling, and the headers to add to
 * the response (CORS, cookies), whichever route answers.
 */
export class Context implements RequestState {
  readonly req: RequestReader;
  readonly state: RequestState = { user: null, twoFactorPassed: false, tokenRoles: null };
  /** The caller's IP address, as the adapter knows it. */
  readonly remoteAddress: string | undefined;
  /** Headers for the response, set before it exists (`c.header`): added to whichever response is returned. */
  readonly headers = new Headers();
  /** The response, once a route answered: middleware may change its headers after `next()`. */
  res: Response | undefined;

  constructor(request: Request, remoteAddress?: string, sent?: string) {
    this.req = new RequestReader(request, sent);
    this.remoteAddress = remoteAddress;
  }

  get user(): CurrentUser | null {
    return this.state.user;
  }

  get twoFactorPassed(): boolean {
    return this.state.twoFactorPassed;
  }

  get tokenRoles(): string[] | null {
    return this.state.tokenRoles;
  }

  get<K extends keyof RequestState>(key: K): RequestState[K] {
    return this.state[key];
  }

  set<K extends keyof RequestState>(key: K, value: RequestState[K]): void {
    this.state[key] = value;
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
    merged.headers.set(name, value);
  }
  for (const cookie of headers.getSetCookie()) merged.headers.append('Set-Cookie', cookie);
  return merged;
}
