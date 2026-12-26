/**
 * Unobase TypeScript client: talks to a Unobase backend over HTTP (/api/rpc, /api/storage, /api/realtime, the project's own routes). Accounts and
 * logins are Better Auth's own client's, on the same session ({@link UnobaseClient.authOptions}).
 *
 * Works in the browser and in Node (or any runtime with `fetch`):
 * - **cookie** mode (default in browsers): the backend sets an HttpOnly session cookie; no token is kept in JS.
 * - **token** mode (default elsewhere): the session's token is kept in memory and sent as
 *   `Authorization: Bearer <token>`.
 *
 * It has no dependencies and knows nothing about a specific project: SQL functions are called by name,
 * typed by the project's database when it is given ({@link createClient}).
 */

/** The user of a session: what Better Auth's `getSession()` answers here, with their roles. */
export interface User {
  id: string;
  email: string;
  /** The user confirmed their email address (the link of the verification email). */
  emailVerified: boolean;
  /** Theirs to change, or a login provider's; empty when not given. */
  name: string;
  /** Their picture's address, or null. */
  image: string | null;
  /** The user's app roles (e.g. `admin`), sorted. Given in SQL or by an admin (docs/auth/authentication.md). */
  roles: string[];
  /** Two-factor authentication is on: logins ask for a code (docs/auth/two-factor.md). */
  twoFactorEnabled?: boolean;
}

export interface StoredFile {
  id: string;
  name: string;
  size: number;
  contentType: string;
  /** Where it is in the storage: a public file is at `publicUrl(path)`. Save the id or the path, never a URL. */
  path: string;
  /** Anyone can read it, without logging in, at {@link StorageApi.publicUrl}. */
  public: boolean;
  /** When it was sent, in ISO 8601: `new Date(createdAt)`. */
  createdAt: string;
}

export interface UploadOptions extends CallOptions {
  /** The file name; required for a Blob that is not a File. */
  name?: string;
  /** Anyone can read it, without logging in (e.g. a profile picture). Default `false`. */
  public?: boolean;
}

/** The methods a SQL function can answer. */
export type RpcMethod = 'GET' | 'QUERY' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Used when no database is given: any function, any arguments, `unknown` result. */
export interface AnyDatabase {
  fn: { Functions: Record<string, { Args: object; Returns: unknown }> };
}

/** The exposed SQL functions of the project's database, as `unobase types` writes them (docs/database/types.md). */
type DatabaseFunctions<D> = D extends { fn: { Functions: infer F } } ? F : never;

type ArgsOf<F> = F extends { Args: infer A } ? A : never;
type ReturnsOf<F> = F extends { Returns: infer R } ? R : never;

/** What a call of a function takes: its arguments, left out when none is required, and the call's options. */
type RpcArgs<A> = [A] extends [never]
  ? [args?: Record<PropertyKey, never>, options?: RpcOptions]
  : Record<PropertyKey, never> extends A
    ? [args?: A, options?: RpcOptions]
    : [args: A, options?: RpcOptions];

/**
 * - `cookie`, `token`: the backend's own sessions (default mode, docs/auth/authentication.md).
 * - `external`: the backend's login server (docs/auth/external-auth.md): {@link ExternalLogin.login} goes there and
 *   back; its access token is sent as a Bearer token and refreshed before it expires.
 */
export type AuthMode = 'cookie' | 'token' | 'external';

/** How to log in to the backend (`GET /api/auth/config`): the forms and buttons to show. */
export type AuthConfig =
  | {
      mode: 'default';
      /** Email and password login is on (`auth.password-login`). */
      password: boolean;
      /** Login with a code sent by email is on (`auth.email-login.enabled`). */
      emailLogin: boolean;
      /** Passkeys are on (`auth.passkeys.enabled`). */
      passkeys: boolean;
      /** Two-factor authentication is on (`auth.two-factor.enabled`). */
      twoFactor: boolean;
      /** The login providers that are on: `id` for Better Auth's `signIn.social`, `name` for the button. */
      providers: { id: string; name: string }[];
    }
  | {
      mode: 'external';
      /** The login server's issuer, as browsers reach it. */
      issuer: string;
      /** The frontend's public client at the login server. */
      clientId: string;
      /** The API the tokens are for, sent to the login server as `resource` (docs/auth/login-server.md). */
      audience: string;
      /** What to ask the login server for, e.g. `openid email profile`. */
      scope: string;
    };

export interface ClientOptions {
  /** Backend URL, e.g. `http://localhost:10101`. Default: same origin (`''`). */
  backendUrl?: string;
  /**
   * Where public files are read from, e.g. `https://files.example.com` (the public bucket, or a CDN in front of it):
   * `publicUrl(path)` is `<storageUrl>/<path>`. Default: the backend, `<backendUrl>/api/storage/public`.
   */
  storageUrl?: string;
  /** Default: `cookie` in a browser (its workers too), `token` elsewhere. `external` for a backend in external mode. */
  auth?: AuthMode;
  /**
   * Initial session token (token mode), e.g. one saved from an earlier login. External mode: an access token got
   * elsewhere (a script, a test), used as is, without login or refresh.
   */
  token?: string | null;
  /** External mode: the frontend's client at the login server. Default: the backend's (`GET /api/auth/config`). */
  clientId?: string;
  /**
   * External mode: where the login server sends the browser back, registered at the login server. Default: the
   * app's root, `<origin>/`; the client then goes back to the page that called {@link ExternalLogin.login}.
   */
  redirectUri?: string;
  /** Custom `fetch` implementation. Default: the global `fetch`. */
  fetch?: typeof fetch;
  /** WebSocket implementation for live channels. Default: the global `WebSocket` (browsers, Node 22+). */
  WebSocket?: WebSocketFactory;
}

/**
 * An error answered by the backend: `{"error": code, "message": ...}` with an HTTP status. `constraint`: the name of the
 * SQL constraint that refused a value (a unique one: the value is taken), if one did. Without an answer (no network, the
 * backend is down), `fetch`'s own error: a TypeError.
 */
export class UnobaseError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly constraint?: string,
  ) {
    super(message);
    this.name = 'UnobaseError';
  }
}

/** What any call takes. */
export interface CallOptions {
  /** Cancels the call, which then fails with an `AbortError`; a SQL function still running is stopped. */
  signal?: AbortSignal | undefined;
}

/** How a function is called: its method, one the function answers (`@method` in its SQL comment; none: POST). */
export interface RpcOptions extends CallOptions {
  /**
   * POST by default. GET sends the arguments in the query string (an array: its name repeated; an empty one, its name
   * with no value); the others, a JSON body.
   */
  method?: RpcMethod;
}

export type RequestBody = object | FormData | Blob | undefined;

/** What StorageApi needs from the client. */
interface Transport {
  /** Where public files are read from (ClientOptions.storageUrl). */
  readonly storageUrl: string;
  request<T>(method: string, path: string, body?: RequestBody, options?: CallOptions): Promise<T>;
  send(method: string, path: string, body?: RequestBody, options?: CallOptions): Promise<Response>;
}

/** External mode's login (docs/auth/external-auth.md): the backend's login server has the accounts. */
export interface ExternalLogin {
  /**
   * The browser leaves for the login server's page and comes back logged in, to the current page or `redirect` (a path
   * of the app). The login server knows the user already when another app logged them in: it sends the browser straight
   * back. Never resolves: the page leaves.
   */
  login(options?: { redirect?: string }): Promise<never>;
  /** Forgets the tokens and ends the login server's session (its page, then back to the app): logged out of every app. */
  logout(): Promise<void>;
  /**
   * Why the last login came back without logging in, on the app's page it came back to (the user refused the consent
   * page: `access_denied`), or null.
   */
  loginError(): Promise<{ code: string; message: string } | null>;
  /** The logged-in user, their roles those of the token; null when not logged in. */
  user(): Promise<User | null>;
}

export class UnobaseClient<D = AnyDatabase> implements Transport {
  readonly storage: StorageApi;
  /** Realtime events (SSE): `client.realtime.on('user', 'project_created', handler)`. */
  readonly realtime: RealtimeApi;

  readonly backendUrl: string;
  readonly storageUrl: string;
  private readonly fetchFn: typeof fetch;
  readonly mode: AuthMode;
  private sessionToken: string | null;
  readonly #external: ExternalSession | null;

  constructor(options: ClientOptions = {}) {
    this.backendUrl = (options.backendUrl ?? '').replace(/\/+$/, '');
    this.storageUrl = (options.storageUrl || `${this.backendUrl}/api/storage/public`).replace(/\/+$/, '');
    this.mode = options.auth ?? (inBrowser() ? 'cookie' : 'token');
    this.sessionToken = options.token ?? null;
    const f = options.fetch ?? globalThis.fetch;
    if (!f) throw new Error('Unobase client: no fetch implementation available');
    this.fetchFn = f.bind(globalThis);
    this.#external =
      this.mode === 'external'
        ? new ExternalSession({
            backendUrl: this.backendUrl,
            fetch: this.fetchFn,
            clientId: options.clientId,
            redirectUri: options.redirectUri,
            token: options.token ?? null,
            session: () => this.request<{ user: User } | null>('GET', '/api/auth/get-session'),
            changed: (change) => {
              if (change === 'token') this.realtime.tokenChanged(this.token!);
              else this.realtime.sessionChanged(change === 'login');
              if (change === 'ended') this.#ended();
            },
          })
        : null;
    this.storage = new StorageApi(this);
    const WebSocketImpl = options.WebSocket ?? (globalThis as { WebSocket?: WebSocketFactory }).WebSocket;
    this.realtime = new RealtimeApi(
      { open: (path, headers, signal) => this.open(path, headers, signal) },
      {
        socketUrl: () => socketUrl(this.backendUrl),
        createSocket: (url) => {
          if (!WebSocketImpl) throw new Error('Unobase client: no WebSocket implementation available');
          return new WebSocketImpl(url);
        },
        token: () => this.bearer(),
      },
    );
  }

  /**
   * The current session token (token mode; always `null` in cookie mode), or external mode's access token. Token mode: one
   * given here is as a login with it, `null` as a logout, for the realtime connections too; the other modes keep theirs.
   */
  get token(): string | null {
    return this.#external ? this.#external.token : this.sessionToken;
  }

  set token(value: string | null) {
    if (this.mode === 'token') this.setSession(value);
  }

  /** External mode's login (docs/auth/external-auth.md); null in the other modes, whose login is Better Auth's client's. */
  get external(): ExternalLogin | null {
    return this.#external;
  }

  /** How to log in to the backend: its own accounts, with the ways that are on, or a login server. */
  authConfig(): Promise<AuthConfig> {
    return this.request<AuthConfig>('GET', '/api/auth/config');
  }

  /** The session Better Auth's client last got or read: another one is another login. */
  #session: string | null = null;

  /**
   * For Better Auth's own client, which logs in, signs up and manages the account (docs/get-started/client.md): this
   * backend, and one session for both clients.
   *
   * ```ts
   * import { createAuthClient } from 'better-auth/client'; // or /react, /vue, /svelte, /solid
   *
   * const client = createClient({ backendUrl });
   * const authClient = createAuthClient({ ...client.authOptions, plugins: [twoFactorClient()] });
   * await authClient.signIn.email({ email, password });
   * await client.rpc('list_my_projects'); // as that user
   * ```
   */
  get authOptions() {
    return {
      ...(this.backendUrl && { baseURL: this.backendUrl }),
      fetchOptions: {
        customFetchImpl: this.fetchFn,
        credentials: this.#credentials,
        auth: { type: 'Bearer' as const, token: async () => (await this.bearer()) ?? undefined },
        onSuccess: ({ request, response, data }: { request: { url: URL | string }; response: Response; data?: any }): void => {
          const path = new URL(request.url, 'http://localhost').pathname;
          // Logged in before this page was loaded.
          if (path.endsWith('/api/auth/get-session')) this.#session ??= sessionOf(data?.session?.token);
          if (path.endsWith('/api/auth/sign-out') || path.endsWith('/api/auth/delete-user')) this.setSession(null);
          // Better Auth's bearer plugin: the session's token, each time it sets the cookie.
          const token = response.headers.get('set-auth-token');
          if (token) this.setSession(token);
          // The second step may have been passed on the same session, which is no new login.
          if (path.includes('/api/auth/two-factor/verify-')) this.realtime.reopen();
        },
      },
    };
  }

  /** The session's cookie, in cookie mode only. */
  get #credentials(): 'include' | 'omit' {
    return this.mode === 'cookie' ? 'include' : 'omit';
  }

  /**
   * Calls an exposed SQL function (a function in the `fn` schema): `POST /api/rpc/<name>`, or another of the methods it
   * answers (`{ method: 'GET' }`, the function's `@method`).
   */
  rpc<K extends keyof DatabaseFunctions<D> & string>(
    name: K,
    ...[args, options]: RpcArgs<ArgsOf<DatabaseFunctions<D>[K]>>
  ): Promise<ReturnsOf<DatabaseFunctions<D>[K]>> {
    const path = `/api/rpc/${encodeURIComponent(name)}`;
    const method = options?.method ?? 'POST';
    const signal = options?.signal;
    if (method !== 'GET') return this.request(method, path, args ?? {}, { signal });
    // GET: the arguments in the query string, an array as its name repeated.
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries((args ?? {}) as Record<string, unknown>)) {
      if (value === undefined || value === null) continue;
      // An empty array: its name with no value (`?tags=`), which the backend reads as [].
      if (Array.isArray(value) && value.length === 0) query.append(key, '');
      for (const item of Array.isArray(value) ? value : [value]) query.append(key, String(item));
    }
    const search = query.toString();
    return this.request('GET', search ? `${path}?${search}` : path, undefined, { signal });
  }

  /** GET on a backend path, a route of the project's own: `client.get<ProjectStats>('/api/project-stats')`. */
  get<T = unknown>(path: string, options?: CallOptions): Promise<T> {
    return this.request<T>('GET', path, undefined, options);
  }

  /** POST on a backend path; typed like {@link get}. */
  post<T = unknown>(path: string, body?: RequestBody, options?: CallOptions): Promise<T> {
    return this.request<T>('POST', path, body, options);
  }

  /** PUT on a backend path; typed like {@link get}. */
  put<T = unknown>(path: string, body?: RequestBody, options?: CallOptions): Promise<T> {
    return this.request<T>('PUT', path, body, options);
  }

  /** PATCH on a backend path; typed like {@link get}. */
  patch<T = unknown>(path: string, body?: RequestBody, options?: CallOptions): Promise<T> {
    return this.request<T>('PATCH', path, body, options);
  }

  /** DELETE on a backend path; typed like {@link get}. */
  delete<T = unknown>(path: string, body?: RequestBody, options?: CallOptions): Promise<T> {
    return this.request<T>('DELETE', path, body, options);
  }

  /** Sends a request and parses the JSON answer (`undefined` for an empty answer, e.g. 204). */
  async request<T>(method: string, path: string, body?: RequestBody, options?: CallOptions): Promise<T> {
    const response = await this.send(method, path, body, options);
    const text = await response.text();
    try {
      return (text ? JSON.parse(text) : undefined) as T;
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw e;
      const type = response.headers.get('Content-Type')?.split(';')[0] || 'something';
      throw new UnobaseError(
        response.status,
        'not_json',
        `${method} ${path} answered ${type}, not JSON: is it the backend that answers there (backendUrl, or the proxy of /api)? An answer that isn't JSON: client.send()`,
      );
    }
  }

  /** Sends a request and returns the raw response; throws {@link UnobaseError} if it is not 2xx. */
  async send(
    method: string,
    path: string,
    body?: RequestBody,
    { signal }: CallOptions = {},
    retried = false,
  ): Promise<Response> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    let payload: BodyInit | undefined;
    if (body instanceof FormData || body instanceof Blob) {
      payload = body;
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const bearer = await this.bearer();
    if (bearer) headers['Authorization'] = `Bearer ${bearer}`;
    const session = this.#session;

    const response = await this.fetchFn(this.backendUrl + path, {
      method,
      headers,
      body: payload,
      credentials: this.#credentials,
      signal: signal ?? null,
    });
    // The backend refused the token (expired, or its session ended: docs/auth/authentication.md), or answered as to a visitor
    // who was logged in (cookie mode). /api/auth/* answers 401 for other reasons.
    if (response.status === 401 && !path.startsWith('/api/auth/')) {
      if (this.#external) {
        if (bearer && !retried && (await this.#external.refused(bearer))) return this.send(method, path, body, { signal }, true);
      } else if (this.mode === 'cookie' ? session && session === this.#session : bearer && bearer === this.sessionToken) {
        this.setSession(null);
        this.#ended();
      }
    }
    if (!response.ok) throw await toError(response);
    return response;
  }

  readonly #loggedOutHandlers = new Set<() => void>();

  /**
   * Called when the session ends without a logout: the backend refused the token (the user logged out on another
   * device or, in external mode, on the login server or in another tab: docs/auth/external-auth.md), or the refresh was
   * refused. Show the login. Returns a remover.
   *
   * Cookie mode: for a user this client knows of, who logged in here or whose session Better Auth's client read
   * (`getSession()`, `useSession()`). A `@public` function answers as to a visitor: no 401, nothing to tell.
   */
  onLoggedOut(handler: () => void): () => void {
    this.#loggedOutHandlers.add(handler);
    return () => this.#loggedOutHandlers.delete(handler);
  }

  #ended(): void {
    callHandlers(this.#loggedOutHandlers);
  }

  /** The token to send: token mode's session token, or external mode's access token (refreshed when near expiry). */
  private async bearer(): Promise<string | null> {
    if (this.#external) return this.#external.accessToken();
    return this.mode === 'token' ? this.sessionToken : null;
  }

  /** After a login or a logout: the token (token mode), and the realtime connections, which follow the session. */
  private setSession(token: string | null): void {
    if (this.mode === 'token') this.sessionToken = token;
    // The same session given again (renewed, the name changed): the connections stay.
    const session = sessionOf(token);
    if (session !== null && session === this.#session) return;
    this.#session = session;
    this.realtime.sessionChanged(token !== null);
  }

  /** Opens a long-lived GET (the realtime stream) with the session; throws {@link UnobaseError} if it is not 2xx. */
  private async open(path: string, extraHeaders: Record<string, string>, signal: AbortSignal): Promise<Response> {
    const headers: Record<string, string> = { ...extraHeaders };
    const bearer = await this.bearer();
    if (bearer) headers['Authorization'] = `Bearer ${bearer}`;
    const response = await this.fetchFn(this.backendUrl + path, {
      method: 'GET',
      headers,
      credentials: this.#credentials,
      cache: 'no-store',
      signal,
    });
    if (!response.ok) throw await toError(response);
    return response;
  }
}

/** Calls the app's handlers, each on its own: one that throws stops neither the others nor the client. */
function callHandlers<A extends unknown[]>(handlers: Iterable<(...args: A) => void>, ...args: A): void {
  for (const handler of [...handlers]) {
    try {
      handler(...args);
    } catch (e) {
      console.error('Unobase client: a handler failed', e);
    }
  }
}

/** The handlers registered for an event, or for all (`'*'`). */
function handlersOf<H>(entries: Iterable<{ event: string; handler: H }>, event: string): H[] {
  return [...entries].filter((entry) => entry.event === '*' || entry.event === event).map((entry) => entry.handler);
}

export class StorageApi {
  constructor(private readonly client: Transport) {}

  /**
   * Uploads a file: private, or public with `{ public: true }` (then shown with {@link publicUrl}). The second
   * argument may be the name alone (required for a Blob that is not a File).
   */
  upload(file: Blob, options?: string | UploadOptions): Promise<StoredFile> {
    const { name, public: isPublic, signal }: UploadOptions = typeof options === 'string' ? { name: options } : (options ?? {});
    const form = new FormData();
    const fileName = name ?? (isNamed(file) ? file.name : 'file');
    form.append('file', file, fileName);
    if (isPublic) form.append('public', 'true');
    return this.client.request<StoredFile>('POST', '/api/storage/files', form, { signal });
  }

  /**
   * The URL of a public file, for an `<img src>` or a link: read straight from the storage when `storageUrl` is
   * set (no backend, no login), otherwise from the backend.
   */
  publicUrl(path: string): string {
    return `${this.client.storageUrl}/${path.split('/').map(encodeURIComponent).join('/')}`;
  }

  /** My files, newest first. */
  list(options?: CallOptions): Promise<StoredFile[]> {
    return this.client.request<StoredFile[]>('GET', '/api/storage/files', undefined, options);
  }

  /** Downloads one of my files (public or not). */
  async download(id: string, options?: CallOptions): Promise<Blob> {
    return (await this.client.send('GET', `/api/storage/files/${encodeURIComponent(id)}`, undefined, options)).blob();
  }

  delete(id: string, options?: CallOptions): Promise<void> {
    return this.client.request<void>('DELETE', `/api/storage/files/${encodeURIComponent(id)}`, undefined, options);
  }
}

/** A realtime event (docs/features/realtime.md), as published from SQL with `ub.publish()` or `ub.notify_user()`. */
export interface RealtimeEvent<P = unknown> {
  /** The channel as subscribed, e.g. `user` or `project:42`. */
  channel: string;
  event: string;
  payload: P;
}

export type RealtimeHandler<P = unknown> = (event: RealtimeEvent<P>) => void;

/** What RealtimeApi needs from the client. */
interface StreamTransport {
  open(path: string, headers: Record<string, string>, signal: AbortSignal): Promise<Response>;
}

/**
 * Realtime events over Server-Sent Events (`GET /api/realtime/events`, docs/features/realtime.md): one stream for all the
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
  private readonly handlers = new Map<string, Set<{ event: string; handler: RealtimeHandler<any> }>>();
  private readonly resyncHandlers = new Set<() => void>();
  private readonly errorHandlers = new Set<(error: UnobaseError) => void>();
  private readonly readyHandlers = new Set<() => void>();
  private abort: AbortController | null = null;
  private lastEventId: string | null = null;
  private retryMs = 1000;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectQueued = false;
  /** Stopped by a 401: a new token may open it again. */
  private refused = false;

  private readonly socket: LiveSocket;

  constructor(
    private readonly transport: StreamTransport,
    socketTransport: SocketTransport,
  ) {
    this.socket = new LiveSocket(socketTransport, (error) => callHandlers(this.errorHandlers, error));
  }

  /**
   * A live channel (WebSocket): `channel.on(event, handler)`, `channel.broadcast(event, payload)`, `channel.leave()`.
   * All channels share one socket, opened on first use and reconnected (channels joined again) after a drop.
   */
  channel(name: string): LiveChannel {
    return this.socket.channel(name);
  }

  /** True while the live channels' socket is open and logged in. */
  get socketConnected(): boolean {
    return this.socket.connected;
  }

  /** This client's presence key while the socket is open (`PresenceMember.key` of its own entries), else null. */
  get connectionId(): string | null {
    return this.socket.connectionId;
  }

  /**
   * Calls `handler` for each event named `event` (or `'*'` for all) on `channel`. Returns a function that removes
   * the handler; the stream closes when no handler is left.
   */
  on<P = unknown>(channel: string, event: string, handler: RealtimeHandler<P>): () => void {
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
    this.socket.close();
  }

  /**
   * Called by the client when external mode's access token was refreshed: the socket gets it. The stream reconnects
   * with it when the backend closes it, at the old token's expiry. What was refused with the old one opens again.
   */
  tokenChanged(token: string): void {
    if (this.refused) this.queueReconnect();
    this.socket.tokenChanged(token);
  }

  /** Called by the client after the session's second step (two-factor): opens what the backend refused until then. */
  reopen(): void {
    if (!this.abort) this.queueReconnect();
    this.socket.reopen();
  }

  /** Called by the client after login and logout. */
  sessionChanged(loggedIn: boolean): void {
    // Another session (maybe another user): start from now, not from the old position.
    this.lastEventId = null;
    this.disconnect();
    if (loggedIn) this.queueReconnect();
    this.socket.sessionChanged(loggedIn);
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
    this.refused = false;
    let silence: ReturnType<typeof setTimeout> | undefined;
    const alive = () => {
      clearTimeout(silence);
      silence = setTimeout(() => abort.abort(), SILENCE_MS);
    };
    const headers: Record<string, string> = { Accept: 'text/event-stream' };
    if (this.lastEventId) headers['Last-Event-ID'] = this.lastEventId;
    const path = `/api/realtime/events?channels=${encodeURIComponent(this.channels.join(','))}`;
    try {
      alive();
      const response = await this.transport.open(path, headers, abort.signal);
      await this.read(response, abort.signal, alive);
      this.retry(abort); // the stream ended (deploy, logout elsewhere…), or went silent: reconnect and resume
    } catch (e) {
      if (this.abort !== abort) return;
      if (e instanceof UnobaseError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) {
        this.abort = null;
        this.refused = e.status === 401;
        callHandlers(this.errorHandlers, e);
        return;
      }
      this.retry(abort); // network error or 5xx
    } finally {
      clearTimeout(silence);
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

  /** Reads the stream until its end; `alive` is called each time something arrives. */
  private async read(response: Response, signal: AbortSignal, alive: () => void): Promise<void> {
    if (!response.body) return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    signal.addEventListener('abort', () => void reader.cancel().catch(() => undefined), { once: true });
    for (;;) {
      const { done, value } = await reader.read();
      if (done || signal.aborted) return;
      alive();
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
      callHandlers(this.readyHandlers);
    } else if (event === 'resync') {
      callHandlers(this.resyncHandlers);
    } else if (event === 'event' && data.length > 0) {
      const message = JSON.parse(data.join('\n')) as RealtimeEvent;
      callHandlers(handlersOf(this.handlers.get(message.channel) ?? [], message.event), message);
    }
  }
}

/** A broadcast received on a live channel (docs/features/realtime.md, "Live channels"). */
export interface LiveMessage<P = unknown> {
  /** The channel as joined, e.g. `room:lobby`. */
  channel: string;
  event: string;
  payload: P;
  /** The user whose page sent it. Null: your backend (`ub.broadcast()`), which no page can pretend to be. */
  from: string | null;
}

export type LiveHandler<P = unknown> = (message: LiveMessage<P>) => void;

/** A presence member (docs/features/realtime.md, "Presence"): a connection that tracked, with its state. */
export interface PresenceMember<S = unknown> {
  /** The connection id: a user with two tabs is two members. */
  key: string;
  /** The user id. */
  user: string;
  state: S;
}

/** What changed: `leaves` are applied, then `joins` (a join with a known key is a new state). */
export interface PresenceChange<S = unknown> {
  joins: PresenceMember<S>[];
  leaves: Omit<PresenceMember<S>, 'state'>[];
}

export type PresenceHandler<S = unknown> = (members: PresenceMember<S>[], change: PresenceChange<S>) => void;

/** The minimal WebSocket the client needs: the browser's, Node's global one, or any compatible implementation. */
export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export type WebSocketFactory = new (url: string) => WebSocketLike;

/** What the live channels need from the client. */
interface SocketTransport {
  /** `ws(s)://…/api/realtime/socket`. */
  socketUrl(): string;
  createSocket(url: string): WebSocketLike;
  /** The token to send in an `auth` message, or null (cookie mode: the cookie logs in). */
  token(): Promise<string | null>;
}

/** The backend sends something on a stream every 25 seconds: this long without anything, the connection is dead. */
const SILENCE_MS = 60_000;

const ERROR_STATUS: Record<string, number> = {
  unauthorized: 401,
  channel_forbidden: 403,
  forbidden: 403,
  payload_too_large: 413,
  rate_limited: 429,
  internal_error: 500,
};

/**
 * A live channel (WebSocket, docs/features/realtime.md): messages that only matter now, sent to whoever is in the channel.
 * Get one with `client.realtime.channel(name)`; it is joined once the socket is open, and joined again after a
 * reconnect.
 */
export class LiveChannel {
  readonly name: string;
  private readonly handlers = new Set<{
    event: string;
    handler: LiveHandler<any>;
  }>();
  private readonly errorHandlers = new Set<(error: UnobaseError) => void>();
  private readonly joinedHandlers = new Set<() => void>();
  private readonly presenceHandlers = new Set<PresenceHandler<any>>();
  private readonly members = new Map<string, PresenceMember>();
  /** The state given to track(), sent again after each join; undefined when not tracking. */
  private tracked: unknown = undefined;
  /** Joined on the current socket. */
  joined = false;
  /** Refused (`channel_forbidden`): not joined again until `channel()` is called again. */
  refused = false;

  constructor(
    name: string,
    private readonly socket: LiveSocket,
  ) {
    this.name = name;
  }

  /** Calls `handler` for each broadcast named `event` (or `'*'` for all). Returns a function that removes it. */
  on<P = unknown>(event: string, handler: LiveHandler<P>): () => void {
    const entry = { event, handler };
    this.handlers.add(entry);
    return () => this.handlers.delete(entry);
  }

  /**
   * Sends to everyone else in the channel (also the user's other tabs and devices), or to the backend's `onMessage` if
   * it has one. Returns false when it couldn't be sent (not joined yet, or disconnected): live messages are not queued.
   */
  broadcast(event: string, payload: unknown = {}): boolean {
    if (!this.joined) return false;
    return this.socket.send({
      type: 'broadcast',
      channel: this.name,
      event,
      payload,
    });
  }

  /**
   * Errors about this channel: `channel_forbidden` (403), `payload_too_large` (413), `rate_limited` (429), and those of
   * the backend's `onMessage`…
   */
  onError(handler: (error: UnobaseError) => void): () => void {
    this.errorHandlers.add(handler);
    return () => this.errorHandlers.delete(handler);
  }

  /** Joined (after each connect and reconnect). */
  onJoined(handler: () => void): () => void {
    this.joinedHandlers.add(handler);
    return () => this.joinedHandlers.delete(handler);
  }

  /** Leaves the channel; the socket closes with the last channel. */
  leave(): void {
    this.tracked = undefined;
    this.socket.leave(this);
  }

  /**
   * Presence: adds this connection to the channel's members with `state` (or replaces its state). Kept: sent again
   * after a reconnect, until `untrack()` or `leave()`.
   */
  track(state: unknown = {}): void {
    this.tracked = state;
    if (this.joined) this.socket.send({ type: 'track', channel: this.name, state });
  }

  /** Removes this connection from the channel's members. */
  untrack(): void {
    if (this.tracked === undefined) return;
    this.tracked = undefined;
    if (this.joined) this.socket.send({ type: 'untrack', channel: this.name });
  }

  /** The members right now (empty while not joined). */
  get presence(): PresenceMember[] {
    return [...this.members.values()];
  }

  /** Calls `handler` with all the members after each change (joined, track, untrack, leave, disconnect). */
  onPresence<S = unknown>(handler: PresenceHandler<S>): () => void {
    this.presenceHandlers.add(handler);
    return () => this.presenceHandlers.delete(handler);
  }

  private emitPresence(change: PresenceChange): void {
    callHandlers(this.presenceHandlers, this.presence, change);
  }

  /** @internal */
  applyPresence(joins: PresenceMember[], leaves: Omit<PresenceMember, 'state'>[]): void {
    if (!this.joined) return; // the members come with joined
    for (const leave of leaves) this.members.delete(leave.key);
    for (const join of joins) this.members.set(join.key, join);
    this.emitPresence({ joins, leaves });
  }

  /** @internal Not joined anymore (left, disconnected, refused): no members. */
  reset(): void {
    this.joined = false;
    if (this.members.size === 0) return;
    const leaves = this.presence.map(({ key, user }) => ({ key, user }));
    this.members.clear();
    this.emitPresence({ joins: [], leaves });
  }

  /** @internal */
  receive(message: LiveMessage): void {
    callHandlers(handlersOf(this.handlers, message.event), message);
  }

  /** @internal */
  setJoined(presence: PresenceMember[] = []): void {
    const again = this.joined;
    this.joined = true;
    const leaves = this.presence.map(({ key, user }) => ({ key, user }));
    this.members.clear();
    for (const member of presence) this.members.set(member.key, member);
    this.emitPresence({ joins: presence, leaves });
    if (again) return; // still joined: the backend had missed changes, and sends the members anew
    if (this.tracked !== undefined)
      this.socket.send({
        type: 'track',
        channel: this.name,
        state: this.tracked,
      });
    callHandlers(this.joinedHandlers);
  }

  /** @internal */
  fail(error: UnobaseError): void {
    if (error.code === 'channel_forbidden') {
      this.reset();
      this.refused = true;
    }
    callHandlers(this.errorHandlers, error);
  }
}

/** The one WebSocket of a client, shared by its live channels. */
class LiveSocket {
  private readonly channels = new Map<string, LiveChannel>();
  private ws: WebSocketLike | null = null;
  private ready = false;
  private retryMs = 1000;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  /** The backend refused the session: no new try before it changes. */
  private refused = false;
  /** `ready.connection`: this socket's presence key. */
  connectionId: string | null = null;

  constructor(
    private readonly transport: SocketTransport,
    private readonly onError: (error: UnobaseError) => void,
  ) {}

  get connected(): boolean {
    return this.ready;
  }

  channel(name: string): LiveChannel {
    let channel = this.channels.get(name);
    if (channel) {
      if (channel.refused) {
        channel.refused = false;
        if (this.ready) this.send({ type: 'join', channel: name });
      }
      return channel;
    }
    channel = new LiveChannel(name, this);
    this.channels.set(name, channel);
    this.refused = false;
    if (this.ready) this.send({ type: 'join', channel: name });
    else if (!this.ws && !this.retryTimer) this.connect();
    return channel;
  }

  leave(channel: LiveChannel): void {
    if (this.channels.get(channel.name) !== channel) return;
    this.channels.delete(channel.name);
    channel.reset();
    if (this.channels.size === 0) this.disconnect();
    else if (this.ready) this.send({ type: 'leave', channel: channel.name });
  }

  send(message: object): boolean {
    if (!this.ws || !this.ready) return false;
    this.ws.send(JSON.stringify(message));
    return true;
  }

  close(): void {
    for (const channel of this.channels.values()) channel.reset();
    this.channels.clear();
    this.disconnect();
  }

  /** The same user's new access token (external mode): the socket stays open, with its channels. */
  tokenChanged(token: string): void {
    if (this.refused) this.reopen();
    else this.send({ type: 'auth', token });
  }

  reopen(): void {
    if (this.refused) this.sessionChanged(true);
  }

  sessionChanged(loggedIn: boolean): void {
    this.disconnect();
    this.refused = !loggedIn;
    if (loggedIn && this.channels.size > 0) this.connect();
  }

  private connect(): void {
    if (this.refused) return;
    const ws = this.transport.createSocket(this.transport.socketUrl());
    this.ws = ws;
    ws.onopen = async () => {
      this.startPings(ws);
      const token = await this.transport.token();
      if (token && this.ws === ws) ws.send(JSON.stringify({ type: 'auth', token }));
    };
    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      let message: Record<string, any>;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      this.dispatch(message);
    };
    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.dropped();
      if (event.code === 4401 || event.code === 4403) {
        this.refused = true;
        this.onError(
          event.code === 4401
            ? new UnobaseError(401, 'unauthorized', event.reason || 'Not logged in')
            : new UnobaseError(403, 'two_factor_required', event.reason),
        );
        return;
      }
      this.scheduleReconnect();
    };
    ws.onerror = () => undefined; // followed by onclose
  }

  private dispatch(message: Record<string, any>): void {
    switch (message['type']) {
      case 'ready':
        this.ready = true;
        this.connectionId = message['connection'] ?? null;
        this.retryMs = 1000;
        for (const channel of this.channels.values()) {
          if (!channel.refused) this.send({ type: 'join', channel: channel.name });
        }
        break;
      case 'joined':
        this.channels.get(message['channel'])?.setJoined(message['presence'] ?? []);
        break;
      case 'presence':
        this.channels.get(message['channel'])?.applyPresence(message['joins'] ?? [], message['leaves'] ?? []);
        break;
      case 'broadcast':
        this.channels.get(message['channel'])?.receive({
          channel: message['channel'],
          event: message['event'],
          payload: message['payload'],
          from: message['from'],
        });
        break;
      case 'pong':
        if (this.pongTimer) clearTimeout(this.pongTimer);
        this.pongTimer = null;
        break;
      case 'error': {
        const error = new UnobaseError(ERROR_STATUS[message['code']] ?? 400, message['code'], message['message']);
        const channel = message['channel'] ? this.channels.get(message['channel']) : undefined;
        if (channel) channel.fail(error);
        else this.onError(error);
        break;
      }
    }
  }

  /** A ping every 25 seconds; no pong within 10 seconds means the connection is dead: reconnect. */
  private startPings(ws: WebSocketLike): void {
    this.pingTimer = setInterval(() => {
      if (this.ws !== ws) return;
      ws.send(JSON.stringify({ type: 'ping' }));
      this.pongTimer ??= setTimeout(() => {
        if (this.ws === ws) ws.close(4000, 'No pong');
        this.dropped();
        this.scheduleReconnect();
      }, 10_000);
    }, 25_000);
  }

  private dropped(): void {
    this.ws = null;
    this.ready = false;
    this.connectionId = null;
    for (const channel of this.channels.values()) channel.reset();
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.pongTimer) clearTimeout(this.pongTimer);
    this.pingTimer = null;
    this.pongTimer = null;
  }

  private scheduleReconnect(): void {
    if (this.channels.size === 0 || this.retryTimer) return;
    const delay = this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, 30_000);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.ws && this.channels.size > 0) this.connect();
    }, delay);
  }

  private disconnect(): void {
    const ws = this.ws;
    this.dropped();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryMs = 1000;
    ws?.close(1000, 'Closed by the client');
  }
}

/** A frontend's runtime configuration (`config.json`, docs/deploy/README.md): one build serves every environment. */
export interface FrontendConfig {
  /** The backend's URL, e.g. `https://api.example.com`. Empty: the page's own origin. */
  backendUrl: string;
  /** Where public files are read from (ClientOptions.storageUrl). Empty: from the backend. */
  storageUrl: string;
  /**
   * External mode (docs/auth/external-auth.md): this frontend's client at the login server (ClientOptions.clientId), when
   * it isn't the backend's. Empty: the backend's.
   */
  authClientId: string;
  /** Unobase's dev mode (UB_DEV_MODE), as `unobase frontend-config` found it: for the app's own dev tools. Default false. */
  devMode: boolean;
}

/**
 * Reads the frontend's `config.json` before the app starts, at the site's root, or where the page's `<base href>` says the
 * app is, whichever of its pages is opened: `createClient({ backendUrl: (await loadConfig()).backendUrl })`. An app in a
 * folder without `<base>` gives its address: `loadConfig('/shop/config.json')`. Each deployment writes its own file (a CI
 * step, the Docker image at startup, or by hand), so the same build works everywhere. No file (404, or the HTML page a
 * static host returns instead) means the defaults: the backend on the same origin.
 */
export async function loadConfig(
  url = 'config.json',
  fetchFn: typeof fetch = globalThis.fetch.bind(globalThis),
): Promise<FrontendConfig> {
  const base = globalThis.document?.querySelector('base[href]') ? document.baseURI : globalThis.location?.origin;
  const response = await fetchFn(base ? new URL(url, base).toString() : url, { cache: 'no-store' });
  const type = response.headers.get('Content-Type') ?? '';
  if (response.status === 404 || (response.ok && type.includes('text/html'))) {
    return { backendUrl: '', storageUrl: '', authClientId: '', devMode: false };
  }
  if (!response.ok) {
    throw new Error(`Unobase client: ${url}: HTTP ${response.status}`);
  }
  const body = (await response.json()) as {
    backendUrl?: unknown;
    storageUrl?: unknown;
    authClientId?: unknown;
    devMode?: unknown;
  };
  const backendUrl = body.backendUrl ?? '';
  const storageUrl = body.storageUrl ?? '';
  const authClientId = body.authClientId ?? '';
  const devMode = body.devMode ?? false;
  if (typeof backendUrl !== 'string') {
    throw new Error(`Unobase client: ${url}: backendUrl must be a string`);
  }
  if (typeof storageUrl !== 'string') {
    throw new Error(`Unobase client: ${url}: storageUrl must be a string`);
  }
  if (typeof authClientId !== 'string') {
    throw new Error(`Unobase client: ${url}: authClientId must be a string`);
  }
  if (typeof devMode !== 'boolean') {
    throw new Error(`Unobase client: ${url}: devMode must be true or false`);
  }
  return { backendUrl, storageUrl, authClientId, devMode };
}

/**
 * Creates a client. See {@link ClientOptions}. `createClient<Database>`, with the types `unobase types` writes
 * (docs/database/types.md), knows the project's SQL functions; without them, results are `unknown`.
 */
export function createClient<D = AnyDatabase>(options: ClientOptions = {}): UnobaseClient<D> {
  return new UnobaseClient<D>(options);
}

/** A page, or a web worker (which has no document): the browser keeps the cookies. */
const inBrowser = (): boolean => typeof document !== 'undefined' || 'WorkerLocation' in globalThis;

/** The session a token is for: it is `<session's name>.<signature>`, and `getSession()` gives the name alone. */
const sessionOf = (token: string | null | undefined): string | null => token?.split('.')[0] ?? null;

/** `ws(s)://<host>/api/realtime/socket` from the backend URL (same origin when it is empty). */
function socketUrl(backendUrl: string): string {
  const base = backendUrl || (typeof location === 'undefined' ? '' : location.origin);
  if (!base) throw new Error('Unobase client: backendUrl is required for live channels outside a browser');
  return base.replace(/^http/, 'ws') + '/api/realtime/socket';
}

function isNamed(file: Blob): file is Blob & { name: string } {
  const name = (file as { name?: unknown }).name;
  return typeof name === 'string' && name !== '';
}

async function toError(response: Response): Promise<UnobaseError> {
  let code = 'http_error';
  let message = `Request failed (${response.status})`;
  let constraint: string | undefined;
  try {
    const body = (await response.json()) as {
      error?: string;
      message?: string;
      constraint?: string;
    };
    code = body.error || code;
    message = body.message || message;
    constraint = body.constraint;
  } catch {
    // not JSON
  }
  return new UnobaseError(response.status, code, message, constraint);
}

/** The access token, how to refresh it, and the ID token for the login server's logout. */
interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  /** Milliseconds since the epoch. */
  expiresAt: number;
}

/** The login server, from the backend's `/api/auth/config` and the server's discovery document. */
interface LoginServer {
  clientId: string;
  audience: string;
  scope: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  endSessionEndpoint: string | null;
}

/** A login on its way to the login server and back (sessionStorage). */
interface PendingLogin {
  state: string;
  verifier: string;
  redirectUri: string;
  /** The app's page to go back to. */
  returnTo: string;
}

const PENDING_KEY = 'unobase.external.login';
const TOKENS_KEY = 'unobase.external.tokens';
/** Try a refresh again after this long: the login server can't be reached, or has too many requests from this address. */
const REFRESH_AGAIN_MS = 10_000;
/** Refresh this long before the access token expires. */
const REFRESH_BEFORE_MS = 30_000;

/**
 * External mode's login (docs/auth/external-auth.md): the authorization code flow with PKCE, as a public client, at the
 * backend's login server (Keycloak, any OpenID Connect provider). The app's tabs share the tokens (localStorage), and
 * refresh the access token before it expires, one at a time: a login server may take a refresh token only once. A page
 * load checks the login server's session with a refresh: logged out of another app, logged out here.
 */
class ExternalSession implements ExternalLogin {
  #tokens: TokenSet | null = null;
  #server: Promise<LoginServer> | null = null;
  #refreshing: Promise<void> | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  readonly #ready: Promise<void>;
  #loginError: { code: string; message: string } | null = null;
  /** Where the app's tabs share the tokens; null: given as is, or the browser has none. */
  readonly #storage: Storage | null;
  /** Another app on the same address, or another client of this one, has its own. */
  readonly #key: string;

  constructor(
    private readonly deps: {
      backendUrl: string;
      fetch: typeof fetch;
      clientId: string | undefined;
      redirectUri: string | undefined;
      token: string | null;
      /** The backend's answer about the token: whose it is. */
      session: () => Promise<{ user: User } | null>;
      /** 'ended': logged out without logout(): in another tab, on the login server, or the refresh was refused. */
      changed: (change: 'login' | 'token' | 'logout' | 'ended') => void;
    },
  ) {
    this.#key = [TOKENS_KEY, deps.backendUrl, deps.clientId].filter(Boolean).join(' ');
    this.#storage = deps.token || typeof location === 'undefined' ? null : storageOrNull('localStorage');
    if (deps.token) {
      // Given as is (a script, a test): no login, no refresh.
      this.#tokens = { accessToken: deps.token, expiresAt: Infinity };
      this.#ready = Promise.resolve();
    } else {
      globalThis.addEventListener?.('storage', ({ storageArea, key }) => {
        // No key: all of it, cleared.
        if (this.#storage && storageArea === this.#storage && (key === this.#key || key === null)) this.#follow();
      });
      this.#ready = this.#start().catch(() => undefined);
    }
  }

  async user(): Promise<User | null> {
    return (await this.deps.session())?.user ?? null;
  }

  async loginError(): Promise<{ code: string; message: string } | null> {
    await this.#ready;
    return this.#loginError;
  }

  /** The current access token, or null. */
  get token(): string | null {
    return this.#tokens?.accessToken ?? null;
  }

  /** The access token for a request: after the page's login completed, refreshed when near expiry. */
  async accessToken(): Promise<string | null> {
    await this.#ready;
    if (this.#tokens && this.#tokens.expiresAt - Date.now() < REFRESH_BEFORE_MS / 2) await this.#refresh();
    return this.#tokens?.accessToken ?? null;
  }

  async login({ redirect }: { redirect?: string } = {}): Promise<never> {
    const storage = storageOrNull('sessionStorage');
    if (!storage || typeof location === 'undefined') {
      throw new Error('Unobase client: external mode logs in from a browser (or give it an access token: token)');
    }
    const server = await this.#loginServer();
    const verifier = randomString();
    const pending: PendingLogin = {
      state: randomString(),
      verifier,
      redirectUri: this.#redirectUri(),
      returnTo: redirect ?? location.pathname + location.search + location.hash,
    };
    storage.setItem(PENDING_KEY, JSON.stringify(pending));
    const url = new URL(server.authorizationEndpoint);
    url.search = new URLSearchParams({
      client_id: server.clientId,
      response_type: 'code',
      scope: server.scope,
      ...resourceOf(server),
      redirect_uri: pending.redirectUri,
      state: pending.state,
      code_challenge: await sha256(verifier),
      code_challenge_method: 'S256',
    }).toString();
    location.assign(url.toString());
    return new Promise<never>(() => undefined);
  }

  async logout(): Promise<void> {
    await this.#ready;
    const idToken = this.#tokens?.idToken;
    this.#clear();
    this.deps.changed('logout');
    if (typeof location === 'undefined') return;
    const server = await this.#loginServer();
    if (!server.endSessionEndpoint) return;
    const url = new URL(server.endSessionEndpoint);
    url.search = new URLSearchParams({
      client_id: server.clientId,
      post_logout_redirect_uri: this.#redirectUri(),
      ...(idToken ? { id_token_hint: idToken } : {}),
    }).toString();
    location.assign(url.toString());
  }

  /** On page load: the end of a login (`?code=…&state=…`), or the tokens the app's tabs share, checked. */
  async #start(): Promise<void> {
    const storage = storageOrNull('sessionStorage');
    if (!storage || typeof location === 'undefined') return;
    const params = new URLSearchParams(location.search);
    const pending = parse<PendingLogin>(storage.getItem(PENDING_KEY));
    if (pending && params.get('state') === pending.state) {
      storage.removeItem(PENDING_KEY);
      history.replaceState(null, '', pending.returnTo);
      const code = params.get('code');
      if (code) {
        this.#save(
          await this.#token(await this.#loginServer(), {
            grant_type: 'authorization_code',
            code,
            redirect_uri: pending.redirectUri,
            code_verifier: pending.verifier,
          }),
        );
        this.deps.changed('login');
        return;
      }
      // Cancelled, or refused (?error=…): the user said no on the consent page, for example.
      const error = params.get('error');
      if (error) this.#loginError = { code: error, message: params.get('error_description') ?? error };
    }
    this.#tokens = this.#saved();
    await this.#refresh();
    if (this.#tokens) this.deps.changed('login');
  }

  /** A new access token with the refresh token; the login server's session ended: logged out. Once at a time. */
  #refresh(): Promise<void> {
    const before = this.#tokens;
    if (!before) return Promise.resolve();
    // One tab at a time; without locks (an old browser, http://), the tabs count on the login server's tolerance.
    const locks = this.#storage && globalThis.navigator?.locks;
    const renew = () => this.#renew(before);
    this.#refreshing ??= (locks ? locks.request(this.#key, renew) : renew()).finally(() => (this.#refreshing = null));
    return this.#refreshing;
  }

  async #renew(before: TokenSet): Promise<void> {
    // Another tab did it, or logged out, meanwhile.
    if (this.#storage) this.#follow();
    if (this.#tokens !== before) return;
    if (!before.refreshToken) {
      if (before.expiresAt <= Date.now()) this.#loggedOut();
      return;
    }
    let tokens: TokenSet;
    try {
      const form = { grant_type: 'refresh_token', refresh_token: before.refreshToken };
      tokens = { ...before, ...(await this.#token(await this.#loginServer(), form)) };
    } catch (e) {
      const refused = e instanceof UnobaseError && e.status >= 400 && e.status < 500 && e.status !== 429;
      if (refused) this.#loggedOut();
      else this.#schedule(REFRESH_AGAIN_MS);
      return;
    }
    // A logout meanwhile stays one.
    if (this.#tokens !== before) return;
    // A Unobase login server's refresh token outlives its session, and then gives tokens that don't name it.
    if (sessionId(before) && !sessionId(tokens)) return this.#loggedOut();
    this.#save(tokens);
    this.deps.changed('token');
  }

  /** The tokens as another tab of the app left them: refreshed, logged in, or logged out. */
  #follow(): void {
    const tokens = this.#saved();
    const before = this.#tokens;
    if (tokens?.accessToken === before?.accessToken) return;
    if (!tokens) return this.#loggedOut();
    this.#use(tokens);
    this.deps.changed(before && claim(before, 'sub') === claim(tokens, 'sub') ? 'token' : 'login');
  }

  async #token(server: LoginServer, form: Record<string, string>): Promise<TokenSet> {
    const response = await this.deps.fetch(server.tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: server.clientId,
        ...resourceOf(server),
        ...form,
      }).toString(),
    });
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok || typeof body['access_token'] !== 'string') {
      throw new UnobaseError(
        response.ok ? 502 : response.status,
        String(body['error'] ?? 'login_failed'),
        String(body['error_description'] ?? 'The login server refused the login'),
      );
    }
    const expiresIn = typeof body['expires_in'] === 'number' ? body['expires_in'] : 300;
    return {
      accessToken: body['access_token'],
      ...(typeof body['refresh_token'] === 'string' && { refreshToken: body['refresh_token'] }),
      ...(typeof body['id_token'] === 'string' && { idToken: body['id_token'] }),
      expiresAt: Date.now() + expiresIn * 1000,
    };
  }

  #saved(): TokenSet | null {
    return parse<TokenSet>(this.#storage?.getItem(this.#key) ?? null);
  }

  #save(tokens: TokenSet): void {
    this.#use(tokens);
    this.#storage?.setItem(this.#key, JSON.stringify(tokens));
  }

  #use(tokens: TokenSet): void {
    this.#tokens = tokens;
    this.#schedule(Math.max(tokens.expiresAt - Date.now() - REFRESH_BEFORE_MS, 5_000));
  }

  #schedule(delayMs: number): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#refresh(), delayMs);
  }

  #loggedOut(): void {
    this.#clear();
    this.deps.changed('ended');
  }

  /**
   * The backend refused the access token (401): a new one with the refresh token, or logged out. True when there is a
   * new token to try again with.
   */
  async refused(token: string): Promise<boolean> {
    await this.#ready;
    if (!this.#tokens || this.#tokens.accessToken !== token) return this.#tokens !== null; // refreshed meanwhile
    if (!this.#tokens.refreshToken) {
      this.#loggedOut();
      return false;
    }
    await this.#refresh();
    return this.#tokens !== null && this.#tokens.accessToken !== token;
  }

  #clear(): void {
    this.#tokens = null;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#storage?.removeItem(this.#key);
  }

  #redirectUri(): string {
    return this.deps.redirectUri ?? `${location.origin}/`;
  }

  #loginServer(): Promise<LoginServer> {
    this.#server ??= (async () => {
      const get = async (url: string) => {
        const response = await this.deps.fetch(url, {
          headers: { Accept: 'application/json' },
        });
        if (!response.ok) throw await toError(response);
        return (await response.json()) as Record<string, unknown>;
      };
      const config = (await get(`${this.deps.backendUrl}/api/auth/config`)) as AuthConfig;
      if (config.mode !== 'external') {
        throw new Error('Unobase client: the backend is not in external mode (auth: "external")');
      }
      const discovery = await get(`${config.issuer}/.well-known/openid-configuration`);
      return {
        clientId: this.deps.clientId ?? config.clientId,
        audience: config.audience,
        scope: config.scope,
        authorizationEndpoint: String(discovery['authorization_endpoint']),
        tokenEndpoint: String(discovery['token_endpoint']),
        endSessionEndpoint:
          typeof discovery['end_session_endpoint'] === 'string' ? discovery['end_session_endpoint'] : null,
      };
    })();
    this.#server.catch(() => (this.#server = null)); // try again next time
    return this.#server;
  }
}

/**
 * The backend's API as `resource` (RFC 8707), for which a Unobase login server makes the access token
 * (docs/auth/login-server.md). Only an absolute URI is a resource: an audience such as Keycloak's `demo-api` isn't sent,
 * Keycloak refusing it (`invalid_target`).
 */
function resourceOf(server: LoginServer): { resource?: string } {
  return /^[a-z][a-z0-9+.-]*:/i.test(server.audience) ? { resource: server.audience } : {};
}

/** The login server's session, when the access token is a JWT that names it. */
const sessionId = (tokens: TokenSet): unknown => claim(tokens, 'sid');

/** What the access token says, when it is a JWT. */
function claim(tokens: TokenSet, name: 'sid' | 'sub'): unknown {
  try {
    const payload = tokens.accessToken.split('.')[1] ?? '';
    return (JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>)[name];
  } catch {
    return undefined;
  }
}

function storageOrNull(kind: 'localStorage' | 'sessionStorage'): Storage | null {
  try {
    return globalThis[kind] ?? null;
  } catch {
    return null; // blocked (privacy settings)
  }
}

function parse<T>(text: string | null): T | null {
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function base64url(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** 32 random bytes, base64url: PKCE's verifier, the state. */
function randomString(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** PKCE's challenge: SHA-256 of the verifier, base64url. */
async function sha256(text: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
}
