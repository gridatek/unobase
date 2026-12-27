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
  /** WebSocket implementation for the channels. Default: the global `WebSocket` (browsers, Node 22+). */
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
  /** The connection of the channels ({@link UnobaseClient.channel}): whether it is open, and closing it. */
  readonly realtime: Realtime;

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
    this.realtime = new Realtime({
      createSocket: () => {
        if (!WebSocketImpl) throw new Error('Unobase client: no WebSocket implementation available');
        return new WebSocketImpl(socketUrl(this.backendUrl));
      },
      token: () => this.bearer(),
    });
  }

  /**
   * Joins a channel (docs/features/realtime.md): it gets what your backend and the other apps in it send, with
   * `channel.on(event, handler)`. Every channel of a client is on one connection, opened with the first one.
   *
   * ```ts
   * const channel = client.channel('room:42');
   * channel.onJoined(loadGame); // at first, and after a lost connection
   * channel.on('moved', ({ x, y }, { from }) => draw(from, x, y));
   * board.onclick = ({ x, y }) => channel.send('move', { x, y }); // once in the channel: false before
   * // Later: channel.leave()
   * ```
   */
  channel(name: string): Channel {
    return this.realtime.channel(name);
  }

  /**
   * The current session token (token mode; always `null` in cookie mode), or external mode's access token. Token mode: one
   * given here is as a login with it, `null` as a logout, for the realtime connection too; the other modes keep theirs.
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
          if (LOGOUTS.some((logout) => path.endsWith(logout))) this.setSession(null);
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

  /** After a login or a logout: the token (token mode), and the realtime connection, which follows the session. */
  private setSession(token: string | null): void {
    if (this.mode === 'token') this.sessionToken = token;
    // The same session given again (renewed, the name changed): the connection stays.
    const session = sessionOf(token);
    if (session !== null && session === this.#session) return;
    this.#session = session;
    this.realtime.sessionChanged(token !== null);
  }

}

/** Better Auth's endpoints after which nobody is logged in; the last one, a guest's (docs/auth/plugins.md). */
const LOGOUTS = ['/api/auth/sign-out', '/api/auth/delete-user', '/api/auth/delete-anonymous-user'];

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

/** What a channel gets, from your backend or from another app. */
export interface ChannelMessage<P = unknown> {
  event: string;
  payload: P;
  /** The user whose app sent it. Null: your backend (`ub.publish()`, `ub.broadcast()`), which no app can pretend to be. */
  from: string | null;
}

export type ChannelHandler<P = unknown> = (payload: P, message: ChannelMessage<P>) => void;

/** What `ub.publish_changes()` sends when a row of a table changes (docs/features/realtime.md, "Following a table"). */
export interface TableChange<Row = unknown> {
  change: 'insert' | 'update' | 'delete';
  /** The columns the project chose to send. */
  row: Row;
  /** Too big for a message: `row` has only its primary key, or nothing. Load it again. */
  partial?: true;
}

/** Who is in a channel (docs/features/realtime.md, "Who is there"): an app that showed itself with {@link Channel.track}. */
export interface ChannelMember<S = unknown> {
  /** Its connection's id: a user with two devices is two members. */
  key: string;
  /** The user's id. */
  user: string;
  /** This app itself. */
  me: boolean;
  state: S;
}

/** Who came or has a new state (`joins`), and who left, with their last state. */
export interface MembersChange<S = unknown> {
  joins: ChannelMember<S>[];
  leaves: ChannelMember<S>[];
}

export type MembersHandler<S = unknown> = (members: ChannelMember<S>[], change: MembersChange<S>) => void;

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

/** What the channels need from the client. */
interface SocketTransport {
  /** Opens `/api/realtime/socket`. */
  createSocket(): WebSocketLike;
  /** The token to log in with, or null (cookie mode: the cookie does it). */
  token(): Promise<string | null>;
}

/** A channel the backend failed to open is asked again after this. */
const JOIN_RETRY_MS = 5_000;

const ERROR_STATUS: Record<string, number> = {
  unauthorized: 401,
  channel_forbidden: 403,
  listen_only: 403,
  forbidden: 403,
  payload_too_large: 413,
  rate_limited: 429,
  internal_error: 500,
};

/** What a channel's handlers are called for. */
interface ChannelHandlers {
  message: Set<{ event: string; handler: ChannelHandler<any> }>;
  joined: Set<() => void>;
  resync: Set<() => void>;
  members: Set<MembersHandler<any>>;
  error: Set<(error: UnobaseError) => void>;
}

/** Adds a handler; returns what removes it. */
function add<H>(handlers: Set<H>, handler: H): () => void {
  handlers.add(handler);
  return () => void handlers.delete(handler);
}

/**
 * A channel (docs/features/realtime.md), from {@link UnobaseClient.channel}. It is joined as soon as the backend answers, and
 * again after a lost connection: what your backend saved for the channel meanwhile (`ub.publish()`) then arrives.
 *
 * Each part of an app that needs a channel asks for its own: they share it, and leave it one by one.
 */
export class Channel {
  readonly name: string;
  readonly #shared: Shared;
  readonly #realtime: Realtime;
  #left = false;
  /** @internal */
  readonly handlers: ChannelHandlers = { message: new Set(), joined: new Set(), resync: new Set(), members: new Set(), error: new Set() };

  /** @internal */
  constructor(shared: Shared, realtime: Realtime) {
    this.name = shared.name;
    this.#shared = shared;
    this.#realtime = realtime;
  }

  /** In the channel now: false until the backend answers, and while the connection is lost. */
  get joined(): boolean {
    return !this.#left && this.#shared.state === 'joined';
  }

  /** Calls `handler` with what is sent to the channel as `event` (`'*'`: everything). Returns a function that removes it. */
  on<P = unknown>(event: string, handler: ChannelHandler<P>): () => void {
    return add(this.handlers.message, { event, handler });
  }

  /**
   * Sends to everyone else in the channel (also the user's other devices), or to your backend's `onMessage` if it has one. It
   * isn't saved. Returns false when it couldn't be sent: not joined yet, or the connection is lost.
   */
  send(event: string, payload: unknown = {}): boolean {
    return this.joined && this.#realtime.send({ type: 'send', channel: this.name, event, payload });
  }

  /**
   * Shows this app to the others in the channel, with `state` (a name, a color…). Kept until {@link untrack} or {@link leave},
   * also after a lost connection. A login or a logout forgets it: call it in {@link onJoined}, to be shown again.
   */
  track(state: unknown = {}): void {
    if (this.#left) return;
    this.#shared.states.delete(this);
    this.#shared.states.set(this, state);
    this.#realtime.show(this.#shared);
  }

  /** Doesn't show this app anymore. */
  untrack(): void {
    if (this.#shared.states.delete(this)) this.#realtime.show(this.#shared);
  }

  /** Who is in the channel now: the apps that showed themselves ({@link track}). Empty while not joined. */
  get members(): ChannelMember[] {
    return this.joined ? [...this.#shared.members.values()] : [];
  }

  /** Calls `handler` with the members, after each change. */
  onMembers<S = unknown>(handler: MembersHandler<S>): () => void {
    return add(this.handlers.members, handler);
  }

  /** Calls `handler` once in the channel (now, if it is already), and again each time after a lost connection. */
  onJoined(handler: () => void): () => void {
    if (this.joined) queueMicrotask(() => this.joined && this.handlers.joined.has(handler) && callHandlers([handler]));
    return add(this.handlers.joined, handler);
  }

  /** Calls `handler` when something saved may have been missed (away too long): load your data again. */
  onResync(handler: () => void): () => void {
    return add(this.handlers.resync, handler);
  }

  /**
   * The channel's errors. It isn't joined, and won't be by itself: `channel_forbidden` (403), `unauthorized` (401, until the
   * next login). Something wasn't sent: `payload_too_large` (413), `rate_limited` (429), and those of your `onMessage`.
   */
  onError(handler: (error: UnobaseError) => void): () => void {
    return add(this.handlers.error, handler);
  }

  /** Leaves the channel. The connection closes with the last one. */
  leave(): void {
    if (this.#left) return;
    this.untrack();
    this.#left = true;
    this.#realtime.leave(this, this.#shared);
  }
}

/** A channel as the connection has it: joined once, whatever the number of {@link Channel}s the app asked for. */
class Shared {
  readonly name: string;
  readonly channels = new Set<Channel>();
  /** `away`: not asked on this connection. `refused`: not asked again until `channel()` is called again, or a login. */
  state: 'away' | 'joining' | 'joined' | 'refused' = 'away';
  /** Its last join's `ref`: the answer to one before (left, then joined again) isn't its answer. */
  ref = '';
  /** Visitors may listen to it too: it is worth a connection after a logout. */
  isPublic = false;
  /** Of the last saved message received: what came after it arrives when it is joined again. */
  position: string | undefined;
  readonly members = new Map<string, ChannelMember>();
  /** What each channel gave to `track()`: the last one is shown. */
  readonly states = new Map<Channel, unknown>();
  /** Sent since it was joined. */
  shown = false;

  constructor(name: string) {
    this.name = name;
  }

  receive(message: ChannelMessage): void {
    for (const { handlers } of [...this.channels]) {
      const listening = [...handlers.message].filter(({ event }) => event === '*' || event === message.event);
      callHandlers(listening.map(({ handler }) => handler), message.payload, message);
    }
  }

  tell(what: 'joined' | 'resync'): void {
    for (const { handlers } of [...this.channels]) callHandlers(handlers[what]);
  }

  fail(error: UnobaseError): void {
    for (const { handlers } of [...this.channels]) callHandlers(handlers.error, error);
  }

  /** Applies who left (by key), then who came or has a new state. */
  change(joins: ChannelMember[], leaves: string[]): void {
    const left = leaves.flatMap((key) => this.members.get(key) ?? []);
    for (const { key } of left) this.members.delete(key);
    for (const member of joins) this.members.set(member.key, member);
    for (const channel of [...this.channels]) callHandlers(channel.handlers.members, channel.members, { joins, leaves: left });
  }

  /** Not in it anymore: nobody to see. */
  out(state: 'away' | 'refused'): void {
    this.state = state;
    if (this.members.size > 0) this.change([], [...this.members.keys()]);
  }
}

/**
 * The one connection of a client, a WebSocket, for all its channels: opened with the first one, closed with the last. It
 * follows the login, and comes back by itself after a drop.
 */
export class Realtime {
  readonly #transport: SocketTransport;
  readonly #channels = new Map<string, Shared>();
  #ws: WebSocketLike | null = null;
  #ready = false;
  /** This connection's id: its key among the members. */
  #connection = '';
  /** Whose the last connection was, since the login: a user's id, or null for a visitor. */
  #user: string | null | undefined;
  #refs = 0;
  #retryMs = 1000;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  #pingTimer: ReturnType<typeof setInterval> | undefined;
  #silenceTimer: ReturnType<typeof setTimeout> | undefined;
  /** The backend refused the session: no new try before it changes. */
  #refused = false;

  /** @internal */
  constructor(transport: SocketTransport) {
    this.#transport = transport;
  }

  /** True while the connection is open, and the backend knows who it is for. */
  get connected(): boolean {
    return this.#ready;
  }

  /** Leaves every channel, and closes the connection: a program in Node can end. */
  close(): void {
    for (const shared of this.#channels.values()) for (const channel of [...shared.channels]) channel.leave();
    this.#channels.clear();
    this.#disconnect();
  }

  /** @internal */
  channel(name: string): Channel {
    let shared = this.#channels.get(name);
    if (!shared) this.#channels.set(name, (shared = new Shared(name)));
    const channel = new Channel(shared, this);
    shared.channels.add(channel);
    if (shared.state === 'refused') shared.state = 'away';
    if (this.#ready) {
      if (shared.state === 'away') this.#join(shared);
    } else if (!this.#ws && !this.#retryTimer) {
      this.#refused = false;
      this.#connect();
    }
    return channel;
  }

  /** @internal */
  leave(channel: Channel, shared: Shared): void {
    shared.channels.delete(channel);
    // Once the app has done its work: a part of it that leaves, and another that joins, keep the channel and the connection.
    queueMicrotask(() => {
      if (shared.channels.size > 0 || this.#channels.get(shared.name) !== shared) return;
      this.#channels.delete(shared.name);
      if (this.#channels.size === 0) this.#disconnect();
      else if (shared.state !== 'away') this.send({ type: 'leave', channel: shared.name });
    });
  }

  /** @internal */
  send(message: object): boolean {
    if (!this.#ready) return false;
    this.#ws!.send(JSON.stringify(message));
    return true;
  }

  /** @internal Shows the others the last state given to `track()`, or nothing anymore. */
  show(shared: Shared): void {
    const { name, state, states } = shared;
    if (state !== 'joined') return;
    shared.shown = true;
    this.send(states.size > 0 ? { type: 'track', channel: name, state: [...states.values()].at(-1) } : { type: 'untrack', channel: name });
  }

  /** @internal The same user's new access token, or the page's first one (external mode): an open connection stays, with its channels. */
  tokenChanged(token: string): void {
    if (this.#refused) this.reopen();
    else this.send({ type: 'auth', token });
  }

  /** @internal The session passed its second step (two-factor): opens what was refused until then. */
  reopen(): void {
    if (!this.#refused) return;
    this.#refused = false;
    if (this.#channels.size > 0) this.#connect();
  }

  /** @internal After a login or a logout. */
  sessionChanged(loggedIn: boolean): void {
    this.#disconnect();
    this.#forgetUser();
    this.#refused = true;
    if (loggedIn || [...this.#channels.values()].some(({ isPublic }) => isPublic)) this.reopen();
  }

  /** Maybe another user, whom the backend lets in: from now, not from where the other one was, nor shown with their state. */
  #forgetUser(): void {
    this.#user = undefined;
    for (const shared of this.#channels.values()) {
      shared.state = 'away';
      shared.position = undefined;
      shared.states.clear();
    }
  }

  #join(shared: Shared): void {
    shared.state = 'joining';
    shared.ref = String(++this.#refs);
    this.send({ type: 'join', channel: shared.name, position: shared.position, ref: shared.ref });
  }

  #connect(): void {
    const ws = this.#transport.createSocket();
    this.#ws = ws;
    ws.onopen = async () => {
      if (this.#ws !== ws) return;
      this.#startPings(ws);
      const token = await this.#transport.token();
      if (this.#ws === ws) ws.send(JSON.stringify({ type: 'auth', ...(token && { token }) }));
    };
    ws.onmessage = (event) => {
      if (this.#ws !== ws) return;
      clearTimeout(this.#silenceTimer);
      this.#silenceTimer = undefined;
      let message: Record<string, any>;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      this.#receive(message);
    };
    ws.onclose = (event) => {
      if (this.#ws !== ws) return;
      this.#dropped();
      if (event.code !== 4401 && event.code !== 4403) {
        this.#reconnect();
        return;
      }
      this.#refused = true;
      const error =
        event.code === 4401
          ? new UnobaseError(401, 'unauthorized', event.reason || 'Not logged in')
          : new UnobaseError(403, 'two_factor_required', event.reason);
      for (const shared of [...this.#channels.values()]) shared.fail(error);
    };
    ws.onerror = () => undefined; // followed by onclose
  }

  #receive(message: Record<string, any>): void {
    if (message['type'] === 'ready') {
      this.#ready = true;
      this.#connection = message['connection'];
      this.#retryMs = 1000;
      const user: string | null = message['user']?.id ?? null;
      if (this.#user !== undefined && this.#user !== user) this.#forgetUser(); // a login in another tab
      this.#user = user;
      for (const shared of this.#channels.values()) if (shared.state === 'away') this.#join(shared);
      return;
    }
    if (message['type'] === 'error') {
      this.#failed(message);
      return;
    }
    const shared = this.#channels.get(message['channel']);
    if (!shared) return;
    const members = (list: Omit<ChannelMember, 'me'>[]) => list.map((m) => ({ ...m, me: m.key === this.#connection }));
    switch (message['type']) {
      case 'message': {
        const { event, payload, from, position } = message;
        if (position) shared.position = position;
        shared.receive({ event, payload, from });
        break;
      }
      case 'joined': {
        const answer = shared.state === 'joining' && message['ref'] === shared.ref;
        // Without having asked: the backend had missed changes, and sends the members anew.
        if (!answer && shared.state !== 'joined') return;
        shared.state = 'joined';
        const joins = members(message['presence']);
        const here = new Set(joins.map(({ key }) => key));
        shared.change(joins, [...shared.members.keys()].filter((key) => !here.has(key)));
        if (!answer) return;
        shared.position = message['position'];
        shared.isPublic = message['public'] === true;
        shared.shown = false;
        if (message['resync']) shared.tell('resync');
        shared.tell('joined');
        // As before the connection was lost, unless the app just did it.
        if (shared.states.size > 0 && !shared.shown) this.show(shared);
        break;
      }
      case 'presence':
        // Before `joined`, which brings the members: nothing.
        if (shared.state === 'joined') shared.change(members(message['joins']), message['leaves'].map((m: { key: string }) => m.key));
        break;
    }
  }

  #failed({ code, message, ref, channel: name }: Record<string, any>): void {
    if (code === 'unauthorized' && ref === undefined) return; // the connection closes, and says so
    const error = new UnobaseError(ERROR_STATUS[code] ?? 400, code, message);
    if (ref === undefined) {
      const shared = this.#channels.get(name);
      if (code === 'channel_forbidden') shared?.out('refused'); // not anymore
      shared?.fail(error);
      return;
    }
    // The answer to a join: of a channel since left, there is nobody to tell.
    const shared = [...this.#channels.values()].find((c) => c.state === 'joining' && c.ref === ref);
    if (!shared) return;
    shared.state = code === 'internal_error' ? 'away' : 'refused';
    if (shared.state === 'away') {
      setTimeout(() => {
        if (this.#ready && shared.state === 'away' && shared.channels.size > 0) this.#join(shared);
      }, JOIN_RETRY_MS);
    }
    shared.fail(error);
  }

  /** A ping every 25 seconds; nothing received within 10 seconds means the connection is dead: reconnect. */
  #startPings(ws: WebSocketLike): void {
    this.#pingTimer = setInterval(() => {
      ws.send(JSON.stringify({ type: 'ping' }));
      this.#silenceTimer ??= setTimeout(() => {
        ws.close(4000, 'No answer');
        this.#dropped();
        this.#reconnect();
      }, 10_000);
    }, 25_000);
  }

  #dropped(): void {
    this.#ws = null;
    this.#ready = false;
    clearInterval(this.#pingTimer);
    clearTimeout(this.#silenceTimer);
    this.#silenceTimer = undefined;
    for (const shared of this.#channels.values()) if (shared.state !== 'refused') shared.out('away');
  }

  #reconnect(): void {
    if (this.#channels.size === 0) return;
    const delay = this.#retryMs;
    this.#retryMs = Math.min(this.#retryMs * 2, 30_000);
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = undefined;
      this.#connect();
    }, delay);
  }

  #disconnect(): void {
    const ws = this.#ws;
    this.#dropped();
    clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
    this.#retryMs = 1000;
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
  if (!base) throw new Error('Unobase client: backendUrl is required for realtime outside a browser');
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
      /** 'token': another one for the same user, or the first one the page has. 'ended': logged out without logout(): in another tab, on the login server, or the refresh was refused. */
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
        this.deps.changed('token');
        return;
      }
      // Cancelled, or refused (?error=…): the user said no on the consent page, for example.
      const error = params.get('error');
      if (error) this.#loginError = { code: error, message: params.get('error_description') ?? error };
    }
    this.#tokens = this.#saved();
    await this.#refresh();
    if (this.#tokens) this.deps.changed('token');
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
