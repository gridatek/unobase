/**
 * Unobase TypeScript client: talks to a Unobase backend over HTTP (/auth, /rpc, /storage, /custom, /realtime).
 *
 * Works in the browser and in Node (or any runtime with `fetch`):
 * - **cookie** mode (default in browsers): the backend sets an HttpOnly session cookie; no token is kept in JS.
 * - **token** mode (default elsewhere): the token returned by signup/login is kept in memory and sent as
 *   `Authorization: Bearer <token>`.
 *
 * It has no dependencies and knows nothing about a specific project: SQL functions are called by name,
 * optionally typed with a {@link RpcFunctions} map.
 */

export interface User {
  id: string;
  email: string;
}

export interface Session {
  user: User;
  token: string;
}

export interface StoredFile {
  id: string;
  name: string;
  size: number;
  contentType: string;
  createdAt: string;
}

/**
 * Describes the exposed SQL functions of a project, to type `client.rpc`:
 *
 * ```ts
 * interface Functions {
 *   create_project: { args: { project_name: string }; returns: Project };
 *   list_my_projects: { args: {}; returns: Project[] };
 * }
 * const client = createClient<Functions>();
 * ```
 */
export type RpcFunctions<F = Record<string, unknown>> = {
  [K in keyof F]: { args: object; returns: unknown };
};

/** Used when no function map is given: any name, any arguments, `unknown` result. */
export type AnyRpcFunctions = Record<
  string,
  { args: object; returns: unknown }
>;

export type AuthMode = 'cookie' | 'token';

export interface ClientOptions {
  /** Backend URL, e.g. `http://localhost:10101`. Default: same origin (`''`). */
  baseUrl?: string;
  /** Default: `cookie` in a browser, `token` elsewhere. */
  auth?: AuthMode;
  /** Initial session token (token mode), e.g. one saved from an earlier login. */
  token?: string | null;
  /** Custom `fetch` implementation. Default: the global `fetch`. */
  fetch?: typeof fetch;
}

/** An error answered by the backend: `{"error": code, "message": ...}` with an HTTP status. */
export class UnobaseError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'UnobaseError';
  }
}

type RpcArgs<
  F extends RpcFunctions<F>,
  K extends keyof F,
> = object extends F[K]['args'] ? [args?: F[K]['args']] : [args: F[K]['args']];

export type RequestBody = object | FormData | Blob | undefined;

/** What AuthApi and StorageApi need from the client. */
interface Transport {
  request<T>(method: string, path: string, body?: RequestBody): Promise<T>;
  send(method: string, path: string, body?: RequestBody): Promise<Response>;
  setSession(session: Session | null): void;
}

export class UnobaseClient<
  F extends RpcFunctions<F> = AnyRpcFunctions,
> implements Transport {
  readonly auth: AuthApi;
  readonly storage: StorageApi;
  /** Realtime events (SSE): `client.realtime.on('user', 'project_created', handler)`. */
  readonly realtime: RealtimeApi;

  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  readonly mode: AuthMode;
  private sessionToken: string | null;

  constructor(options: ClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '');
    this.mode =
      options.auth ?? (typeof document === 'undefined' ? 'token' : 'cookie');
    this.sessionToken = options.token ?? null;
    const f = options.fetch ?? globalThis.fetch;
    if (!f)
      throw new Error('Unobase client: no fetch implementation available');
    this.fetchFn = f.bind(globalThis);
    this.auth = new AuthApi(this);
    this.storage = new StorageApi(this);
    this.realtime = new RealtimeApi({
      open: (path, headers, signal) => this.open(path, headers, signal),
    });
  }

  /** The current session token (token mode only; always `null` in cookie mode). */
  get token(): string | null {
    return this.sessionToken;
  }

  set token(value: string | null) {
    this.sessionToken = value;
  }

  /** Calls an exposed SQL function (a function in the `public` schema): `POST /rpc/<name>`. */
  rpc<K extends keyof F & string>(
    name: K,
    ...[args]: RpcArgs<F, K>
  ): Promise<F[K]['returns']> {
    return this.request<F[K]['returns']>(
      'POST',
      `/rpc/${encodeURIComponent(name)}`,
      args ?? {},
    );
  }

  /** GET on any backend path, e.g. a custom endpoint: `client.get('/custom/project-stats')`. */
  get<T>(path: string): Promise<T> {
    return this.request<T>('GET', path);
  }

  /** POST on any backend path, e.g. a custom endpoint. */
  post<T>(path: string, body?: RequestBody): Promise<T> {
    return this.request<T>('POST', path, body);
  }

  /** Sends a request and parses the JSON answer (`undefined` for an empty answer, e.g. 204). */
  async request<T>(
    method: string,
    path: string,
    body?: RequestBody,
  ): Promise<T> {
    const response = await this.send(method, path, body);
    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /** Sends a request and returns the raw response; throws {@link UnobaseError} if it is not 2xx. */
  async send(
    method: string,
    path: string,
    body?: RequestBody,
  ): Promise<Response> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    let payload: BodyInit | undefined;
    if (body instanceof FormData || body instanceof Blob) {
      payload = body;
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    if (this.mode === 'token' && this.sessionToken) {
      headers['Authorization'] = `Bearer ${this.sessionToken}`;
    }

    const response = await this.fetchFn(this.baseUrl + path, {
      method,
      headers,
      body: payload,
      credentials: this.mode === 'cookie' ? 'include' : 'omit',
    });
    if (!response.ok) throw await toError(response);
    return response;
  }

  /** Called by {@link AuthApi} after signup/login/logout. */
  setSession(session: Session | null): void {
    this.sessionToken = this.mode === 'token' && session ? session.token : null;
    this.realtime.sessionChanged(session !== null);
  }

  /** Opens a long-lived GET (the realtime stream) with the session; throws {@link UnobaseError} if it is not 2xx. */
  private async open(
    path: string,
    extraHeaders: Record<string, string>,
    signal: AbortSignal,
  ): Promise<Response> {
    const headers: Record<string, string> = { ...extraHeaders };
    if (this.mode === 'token' && this.sessionToken) {
      headers['Authorization'] = `Bearer ${this.sessionToken}`;
    }
    const response = await this.fetchFn(this.baseUrl + path, {
      method: 'GET',
      headers,
      credentials: this.mode === 'cookie' ? 'include' : 'omit',
      cache: 'no-store',
      signal,
    });
    if (!response.ok) throw await toError(response);
    return response;
  }
}

export class AuthApi {
  constructor(private readonly client: Transport) {}

  /** Creates an account and logs in. */
  async signup(email: string, password: string): Promise<Session> {
    const session = await this.client.request<Session>('POST', '/auth/signup', {
      email,
      password,
    });
    this.client.setSession(session);
    return session;
  }

  async login(email: string, password: string): Promise<Session> {
    const session = await this.client.request<Session>('POST', '/auth/login', {
      email,
      password,
    });
    this.client.setSession(session);
    return session;
  }

  /** Ends the session on the backend and forgets it locally. */
  async logout(): Promise<void> {
    try {
      await this.client.request<void>('POST', '/auth/logout');
    } finally {
      this.client.setSession(null);
    }
  }

  /** The logged-in user, or `null` when not logged in. */
  async me(): Promise<User | null> {
    try {
      return await this.client.request<User>('GET', '/auth/me');
    } catch (e) {
      if (e instanceof UnobaseError && e.status === 401) return null;
      throw e;
    }
  }
}

export class StorageApi {
  constructor(private readonly client: Transport) {}

  /** Uploads a private file. `name` is required for a Blob that is not a File. */
  upload(file: Blob, name?: string): Promise<StoredFile> {
    const form = new FormData();
    const fileName = name ?? (isNamed(file) ? file.name : 'file');
    form.append('file', file, fileName);
    return this.client.request<StoredFile>('POST', '/storage/files', form);
  }

  /** My files, newest first. */
  list(): Promise<StoredFile[]> {
    return this.client.request<StoredFile[]>('GET', '/storage/files');
  }

  /** Downloads one of my files. */
  async download(id: string): Promise<Blob> {
    return (
      await this.client.send('GET', `/storage/files/${encodeURIComponent(id)}`)
    ).blob();
  }

  delete(id: string): Promise<void> {
    return this.client.request<void>(
      'DELETE',
      `/storage/files/${encodeURIComponent(id)}`,
    );
  }
}

/** A realtime event (docs/realtime.md), as published from SQL with `realtime.publish()` or `realtime.notify_user()`. */
export interface RealtimeEvent<P = unknown> {
  /** The channel as subscribed, e.g. `user` or `project:42`. */
  channel: string;
  event: string;
  payload: P;
}

export type RealtimeHandler<P = unknown> = (event: RealtimeEvent<P>) => void;

/** What RealtimeApi needs from the client. */
interface StreamTransport {
  open(
    path: string,
    headers: Record<string, string>,
    signal: AbortSignal,
  ): Promise<Response>;
}

/**
 * Realtime events over Server-Sent Events (`GET /realtime/events`, docs/realtime.md): one stream for all the
 * subscribed channels, opened on first use, reconnected after a network error and resumed from the last event
 * received, so nothing is missed. When the backend can't resume (too long away), {@link onResync} handlers run:
 * reload your data.
 *
 * ```ts
 * const stop = client.realtime.on('user', 'project_created', ({ payload }) => reload());
 * client.realtime.onResync(() => reloadEverything());
 * ```
 *
 * Logging out closes the stream; logging in again reopens it for the handlers still registered.
 */
export class RealtimeApi {
  private readonly handlers = new Map<
    string,
    Set<{ event: string; handler: RealtimeHandler<any> }>
  >();
  private readonly resyncHandlers = new Set<() => void>();
  private readonly errorHandlers = new Set<(error: UnobaseError) => void>();
  private readonly readyHandlers = new Set<() => void>();
  private abort: AbortController | null = null;
  private lastEventId: string | null = null;
  private retryMs = 1000;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectQueued = false;

  constructor(private readonly transport: StreamTransport) {}

  /**
   * Calls `handler` for each event named `event` (or `'*'` for all) on `channel`. Returns a function that removes
   * the handler; the stream closes when no handler is left.
   */
  on<P = unknown>(
    channel: string,
    event: string,
    handler: RealtimeHandler<P>,
  ): () => void {
    let set = this.handlers.get(channel);
    const isNew = !set;
    if (!set) this.handlers.set(channel, (set = new Set()));
    const entry = { event, handler };
    set.add(entry);
    if (isNew) this.queueReconnect();
    return () => {
      set.delete(entry);
      if (set.size === 0 && this.handlers.get(channel) === set) {
        this.handlers.delete(channel);
        this.queueReconnect();
      }
    };
  }

  /** Events were possibly missed (the backend couldn't resume): reload your data. Returns a remover. */
  onResync(handler: () => void): () => void {
    this.resyncHandlers.add(handler);
    return () => this.resyncHandlers.delete(handler);
  }

  /** The stream is live (after each connect and reconnect). Returns a remover. */
  onReady(handler: () => void): () => void {
    this.readyHandlers.add(handler);
    return () => this.readyHandlers.delete(handler);
  }

  /**
   * The stream stopped and won't reconnect by itself: not logged in (401), a channel refused (403) or invalid (400),
   * realtime not set up (404). A later login reconnects. Returns a remover.
   */
  onError(handler: (error: UnobaseError) => void): () => void {
    this.errorHandlers.add(handler);
    return () => this.errorHandlers.delete(handler);
  }

  /** The channels subscribed to. */
  get channels(): string[] {
    return [...this.handlers.keys()];
  }

  /** True while the stream is open or connecting. */
  get connected(): boolean {
    return this.abort !== null;
  }

  /** Removes every handler and closes the stream. */
  close(): void {
    this.handlers.clear();
    this.disconnect();
  }

  /** Called by the client after login and logout. */
  sessionChanged(loggedIn: boolean): void {
    // Another session (maybe another user): start from now, not from the old position.
    this.lastEventId = null;
    this.disconnect();
    if (loggedIn) this.queueReconnect();
  }

  private disconnect(): void {
    this.abort?.abort();
    this.abort = null;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  /** Reconnects once after the current task, so several `on()` calls in a row open one stream. */
  private queueReconnect(): void {
    if (this.reconnectQueued) return;
    this.reconnectQueued = true;
    queueMicrotask(() => {
      this.reconnectQueued = false;
      this.disconnect();
      this.retryMs = 1000;
      if (this.handlers.size > 0) void this.connect();
      else this.lastEventId = null; // nothing subscribed: nothing to resume
    });
  }

  private async connect(): Promise<void> {
    const abort = new AbortController();
    this.abort = abort;
    const headers: Record<string, string> = { Accept: 'text/event-stream' };
    if (this.lastEventId) headers['Last-Event-ID'] = this.lastEventId;
    const path = `/realtime/events?channels=${encodeURIComponent(this.channels.join(','))}`;
    try {
      const response = await this.transport.open(path, headers, abort.signal);
      await this.read(response, abort.signal);
      if (abort.signal.aborted) return;
      this.retry(abort); // the backend ended the stream (deploy, logout elsewhere…): reconnect and resume
    } catch (e) {
      if (abort.signal.aborted) return;
      if (
        e instanceof UnobaseError &&
        e.status >= 400 &&
        e.status < 500 &&
        e.status !== 408 &&
        e.status !== 429
      ) {
        if (this.abort === abort) this.abort = null;
        for (const handler of [...this.errorHandlers]) handler(e);
        return;
      }
      this.retry(abort); // network error or 5xx
    }
  }

  private retry(abort: AbortController): void {
    if (this.abort !== abort) return;
    const delay = this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, 30_000);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.abort === abort && this.handlers.size > 0) void this.connect();
    }, delay);
  }

  private async read(response: Response, signal: AbortSignal): Promise<void> {
    if (!response.body) return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    signal.addEventListener(
      'abort',
      () => void reader.cancel().catch(() => undefined),
      { once: true },
    );
    for (;;) {
      const { done, value } = await reader.read();
      if (done || signal.aborted) return;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n?/g, '\n');
      let end: number;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (!signal.aborted) this.dispatch(block);
      }
    }
  }

  private dispatch(block: string): void {
    let event = 'message';
    let id: string | undefined;
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line === '' || line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (field === 'event') event = value;
      else if (field === 'id') id = value;
      else if (field === 'data') data.push(value);
    }
    if (id !== undefined) this.lastEventId = id;
    if (event === 'ready') {
      this.retryMs = 1000;
      for (const handler of [...this.readyHandlers]) handler();
    } else if (event === 'resync') {
      for (const handler of [...this.resyncHandlers]) handler();
    } else if (event === 'event' && data.length > 0) {
      const message = JSON.parse(data.join('\n')) as RealtimeEvent;
      for (const entry of [...(this.handlers.get(message.channel) ?? [])]) {
        if (entry.event === '*' || entry.event === message.event)
          entry.handler(message);
      }
    }
  }
}

/** Creates a client. See {@link ClientOptions}. */
export function createClient<F extends RpcFunctions<F> = AnyRpcFunctions>(
  options: ClientOptions = {},
): UnobaseClient<F> {
  return new UnobaseClient<F>(options);
}

function isNamed(file: Blob): file is Blob & { name: string } {
  const name = (file as { name?: unknown }).name;
  return typeof name === 'string' && name !== '';
}

async function toError(response: Response): Promise<UnobaseError> {
  let code = 'http_error';
  let message = `Request failed (${response.status})`;
  try {
    const body = (await response.json()) as {
      error?: string;
      message?: string;
    };
    code = body.error || code;
    message = body.message || message;
  } catch {
    // not JSON
  }
  return new UnobaseError(response.status, code, message);
}
