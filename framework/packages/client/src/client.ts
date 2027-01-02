import { toError, UnobaseError } from './errors.js';
import { type ExternalLogin, ExternalSession } from './external.js';
import { callHandlers, type Channel, Connection, type Realtime, type WebSocketFactory } from './realtime.js';
import { PushApi } from './push.js';
import { StorageApi } from './storage.js';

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
  /** Their locale, e.g. `fr` or `fr-CA`, as your app gave it (docs/features/translations.md). */
  locale?: string | null;
  /** Two-factor authentication is on: logins ask for a code (docs/auth/two-factor.md). */
  twoFactorEnabled?: boolean;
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

/**
 * An argument as the app gives it: where it is a text, also a value that JSON writes as one, `Temporal`'s for example
 * (docs/database/dates.md). By its shape: an app without `Temporal`'s types compiles too.
 */
type Given<A> = A extends string
  ? string extends A
    ? A | { toJSON(): string }
    : A
  : A extends readonly (infer Item)[]
    ? Given<Item>[]
    : A extends object
      ? { [K in keyof A]: Given<A[K]> }
      : A;

/** What a call of a function takes: its arguments, left out when none is required, and the call's options. */
type RpcArgs<A> = [A] extends [never]
  ? [args?: Record<PropertyKey, never>, options?: RpcOptions]
  : Record<PropertyKey, never> extends A
    ? [args?: Given<A>, options?: RpcOptions]
    : [args: Given<A>, options?: RpcOptions];

/**
 * A `Temporal.ZonedDateTime` as its moment in UTC: its own text ends in `[Europe/Paris]`, which PostgreSQL doesn't read.
 * By its name: a polyfill has a class of its own.
 */
function inUtc(value: unknown): string | undefined {
  if (Object.prototype.toString.call(value) !== '[object Temporal.ZonedDateTime]') return undefined;
  return String((value as { toInstant(): unknown }).toInstant());
}

/** A boxed primitive inherits a valueOf before Object.prototype, even in another window. Don't read any getters. */
function mayBeBoxed(value: object): boolean {
  let parent: object | null = Object.getPrototypeOf(value);
  if (!parent || parent === Object.prototype) return false;
  const seen = new Set<object>(); // A proxy can report a cycle in its prototype chain.
  while (parent && parent !== Object.prototype && !seen.has(parent)) {
    seen.add(parent);
    const next: object | null = Object.getPrototypeOf(parent);
    if (next && Object.hasOwn(parent, 'valueOf')) return true;
    parent = next;
  }
  return false;
}

/** JSON must see boxed primitives and raw JSON directly. Unbox a bigint here so GET can send its digits. */
function jsonScalar(value: object, bigints: boolean): object | string | undefined {
  if ((JSON as { isRawJSON?(value: object): boolean }).isRawJSON?.(value)) return value;
  if (Array.isArray(value) || !mayBeBoxed(value)) return undefined;
  // An iframe has its own constructors, so instanceof can't rule those out.
  const local = value instanceof Object;
  for (const box of [Number, String, Boolean, BigInt]) {
    if (local && !(value instanceof box)) continue;
    try {
      const unbox: () => unknown = box.prototype.valueOf;
      const primitive = unbox.call(value);
      return bigints && typeof primitive === 'bigint' ? String(primitive) : value;
    } catch {
      // Another type, or an object that only inherits the prototype.
    }
  }
  return undefined;
}

/**
 * The JSON of a body, as `JSON.stringify` writes it but for {@link inUtc}. Its function gets each value as a text already.
 * To know the one that was given, without reading it again (a getter could give another one), JSON reads each object
 * through a proxy that keeps it.
 *
 * @param bigints whether a bigint is written, as a text; an error otherwise, as JSON has none
 */
function toJson(body: unknown, bigints = false): string {
  let given = body;
  const proxies = new Map<object, object>(); // the same one each time: JSON finds a circle by it
  return JSON.stringify(body, (_key, written: unknown) => {
    if (typeof written === 'string') return inUtc(given) ?? written;
    if (typeof written === 'bigint' && bigints) return String(written);
    if (typeof written !== 'object' || written === null) return written;
    const scalar = jsonScalar(written, bigints);
    if (scalar !== undefined) return scalar;
    let proxy = proxies.get(written);
    if (!proxy) proxies.set(written, (proxy = new Proxy(written, { get: (object, name) => (given = Reflect.get(object, name)) })));
    return proxy;
  });
}

/** `JSON.parse`, with each number as the text it was: a JavaScript number may not hold it. */
const parseNumbersAsText = (json: string): unknown =>
  (JSON.parse as (json: string, reviver: (key: string, value: unknown, context?: { source?: string }) => unknown) => unknown)(json, (_key, value, context) =>
    typeof value === 'number' ? (context?.source ?? String(value)) : value,
  );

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
   * This app's name in `unobase.yaml` (`apps.<name>`): `config.json` has it ({@link loadConfig}). What its users ask for by
   * email opens it, with its own emails (docs/features/email.md). Default: the project's main frontend.
   */
  app?: string;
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
  /** External mode: the frontend's client at the login server, as in `config.json`. Default: the backend's (`GET /api/auth/config`). */
  authClientId?: string;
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

/** What any call takes. */
export interface CallOptions {
  /** Cancels the call, which then fails with an `AbortError`; a SQL function still running is stopped. */
  signal?: AbortSignal | undefined;
  /**
   * Makes a call that changes data safe to send again: with the same key, it does its work once, and has the first
   * one's answer. `crypto.randomUUID()`, made once for each thing to do, not for each click. For a logged-in user, on a
   * SQL function or a route that uses `ub.db.once`.
   */
  key?: string | undefined;
}

/** What {@link UnobaseClient.send} takes. */
export interface SendOptions extends CallOptions {
  /** Headers added to the request. */
  headers?: Record<string, string>;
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

export class UnobaseClient<D = AnyDatabase> {
  readonly storage: StorageApi;
  readonly push: PushApi;
  readonly backendUrl: string;
  readonly storageUrl: string;
  readonly mode: AuthMode;
  readonly #app: string | undefined;
  readonly #fetch: typeof fetch;
  #sessionToken: string | null;
  readonly #external: ExternalSession | null;
  readonly #connection: Connection;

  constructor(options: ClientOptions = {}) {
    this.backendUrl = (options.backendUrl ?? '').replace(/\/+$/, '');
    this.storageUrl = (options.storageUrl || `${this.backendUrl}/api/storage/public`).replace(/\/+$/, '');
    this.#app = options.app;
    this.mode = options.auth ?? (inBrowser() ? 'cookie' : 'token');
    if (options.token && this.mode === 'cookie') {
      throw new Error("Unobase client: cookie mode, a browser's, doesn't send a token. To send this one: createClient({ auth: 'token', token })");
    }
    this.#sessionToken = options.token ?? null;
    const f = options.fetch ?? globalThis.fetch;
    if (!f) throw new Error('Unobase client: no fetch implementation available');
    this.#fetch = f.bind(globalThis);
    this.#external =
      this.mode === 'external'
        ? new ExternalSession({
            backendUrl: this.backendUrl,
            fetch: this.#fetch,
            clientId: options.authClientId || undefined,
            redirectUri: options.redirectUri,
            token: options.token ?? null,
            session: () => this.request<{ user: User } | null>('GET', '/api/auth/get-session'),
            changed: (change) => {
              if (change === 'token') this.#connection.tokenChanged(this.token!);
              else this.#connection.sessionChanged(change === 'login' || change === 'replaced');
              if (change === 'ended' || change === 'replaced') this.#ended();
            },
          })
        : null;
    this.storage = new StorageApi(this);
    this.push = new PushApi(this);
    const WebSocketImpl = options.WebSocket ?? (globalThis as { WebSocket?: WebSocketFactory }).WebSocket;
    this.#connection = new Connection({
      createSocket: () => {
        if (!WebSocketImpl) throw new Error('Unobase client: no WebSocket implementation available');
        return new WebSocketImpl(socketUrl(this.backendUrl));
      },
      token: () => this.#bearer(),
    });
  }

  /** The connection of the channels ({@link UnobaseClient.channel}): whether it is open, and closing it. */
  get realtime(): Realtime {
    return this.#connection;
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
    return this.#connection.channel(name);
  }

  /**
   * The current session token (token mode; always `null` in cookie mode), or external mode's access token. Token mode: one
   * given here is as a login with it, `null` as a logout, for the realtime connection too; the other modes keep theirs.
   */
  get token(): string | null {
    return this.#external ? this.#external.token : this.#sessionToken;
  }

  set token(value: string | null) {
    if (this.mode === 'token') this.#setSession(value);
  }

  /** External mode's login (docs/auth/external-auth.md); null in the other modes, whose login is Better Auth's client's. */
  get external(): ExternalLogin | null {
    return this.#external;
  }

  /** How to log in to the backend: its own accounts, with the ways that are on, or a login server. */
  authConfig(options?: CallOptions): Promise<AuthConfig> {
    return this.request<AuthConfig>('GET', '/api/auth/config', undefined, options);
  }

  /** The session Better Auth's client last got or read: another one is another login. */
  #session: string | null = null;
  /** Whose session it is, null when the answer didn't say. */
  #user: string | null = null;
  /** The session known when each request of Better Auth's client left. */
  readonly #asked = new WeakMap<object, string | null>();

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
        customFetchImpl: this.#fetch,
        credentials: this.#credentials,
        ...(this.#app && { headers: { 'Unobase-App': this.#app } }),
        auth: { type: 'Bearer' as const, token: async () => (await this.#bearer()) ?? undefined },
        onRequest: (request: object): void => void this.#asked.set(request, this.#session),
        // Not onSuccess: the app's own runs before it, and may already call the backend.
        onResponse: async ({ request, response }: { request: { url: URL | string }; response: Response }): Promise<void> => {
          if (!response.ok) return;
          const path = new URL(request.url, 'http://localhost').pathname;
          // Undefined: cancelled while it arrived, as `useSession()` does.
          const data: any = await response.clone().json().catch(() => undefined);
          const user: string | null = data?.user?.id ?? null;
          if (path.endsWith('/api/auth/get-session')) {
            // A login or a logout here since it was asked: the answer is about before. A cookie it renews is the browser's.
            const late = this.#asked.get(request) !== this.#session;
            if (late && this.mode === 'token') return;
            if (!late && data !== undefined) this.#sessionRead(sessionOf(data?.session?.token), user);
          }
          if (LOGOUTS.some((logout) => path.endsWith(logout))) this.#setSession(null);
          // Better Auth's bearer plugin: the session's token, each time it sets the cookie.
          const token = response.headers.get('set-auth-token');
          if (token) this.#setSession(token, user);
          // The second step may have been passed on the same session, which is no new login.
          if (path.includes('/api/auth/two-factor/verify-')) this.#connection.reopen();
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
  async rpc<K extends keyof DatabaseFunctions<D> & string>(
    name: K,
    ...[args, options]: RpcArgs<ArgsOf<DatabaseFunctions<D>[K]>>
  ): Promise<ReturnsOf<DatabaseFunctions<D>[K]>> {
    const path = `/api/rpc/${encodeURIComponent(name)}`;
    const method = options?.method ?? 'POST';
    const signal = options?.signal;
    if (method !== 'GET') return this.request(method, path, args ?? {}, { signal, key: options?.key });
    // GET: the arguments in the query string, with the values the other methods send, an array as its name repeated.
    const query = new URLSearchParams();
    const given = parseNumbersAsText(toJson(args ?? {}, true) ?? 'null'); // undefined: a toJSON() gave it
    if (typeof given !== 'object' || given === null || Array.isArray(given)) {
      throw new TypeError(`The arguments of ${name} must be an object, in JSON too: their toJSON() gives something else`);
    }
    for (const [key, value] of Object.entries(given as Record<string, unknown>)) {
      const items: unknown[] = Array.isArray(value) ? value : [value];
      // An omitted argument takes the SQL default. A single empty string in a list would become [].
      if (items.some((item) => typeof item === 'object') || (Array.isArray(value) && items.length === 1 && items[0] === '')) {
        throw new TypeError(`GET can't represent the value of ${key}: use QUERY or POST, but for NaN, Infinity and an invalid Date, which JSON writes as null`);
      }
      // An empty array: its name with no value (`?tags=`), which the backend reads as [].
      if (items.length === 0) items.push('');
      for (const item of items) query.append(key, String(item));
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
  async send(method: string, path: string, body?: RequestBody, { signal, key, headers: added }: SendOptions = {}): Promise<Response> {
    const headers: Record<string, string> = { Accept: 'application/json', ...(key !== undefined && { 'Idempotency-Key': key }), ...added };
    let payload: BodyInit | undefined;
    if (body instanceof FormData || body instanceof Blob) {
      payload = body;
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = toJson(body);
    }
    const bearer = await this.#bearer();
    const session = this.#session;
    const sendAs = (token: string | null) =>
      this.#fetch(this.backendUrl + path, {
        method,
        headers: { ...headers, ...(token && { Authorization: `Bearer ${token}` }) },
        body: payload,
        credentials: this.#credentials,
        signal: signal ?? null,
      });

    let response = await sendAs(bearer);
    // The backend refused the token (expired, or its session ended: docs/auth/authentication.md), or answered as to a visitor
    // who was logged in (cookie mode). /api/auth/* answers 401 for other reasons.
    if (response.status === 401 && !path.startsWith('/api/auth/')) {
      if (this.#external) {
        const next = bearer && (await this.#external.refused(bearer));
        if (next) response = await sendAs(next);
      } else if (this.mode === 'cookie' ? session && session === this.#session : bearer && bearer === this.#sessionToken) {
        this.#setSession(null);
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
   * refused. Also when another user logged in in another tab. Show the login, or load the page again. Returns a remover.
   *
   * Cookie mode: for a user this client knows of, who logged in here or whose session Better Auth's client read
   * (`getSession()`, `useSession()`), and once it reads another one, or none. A `@public` function answers as to a
   * visitor: no 401, nothing to tell.
   */
  onLoggedOut(handler: () => void): () => void {
    this.#loggedOutHandlers.add(handler);
    return () => this.#loggedOutHandlers.delete(handler);
  }

  #ended(): void {
    callHandlers(this.#loggedOutHandlers);
  }

  /** The token to send: token mode's session token, or external mode's access token (refreshed when near expiry). */
  async #bearer(): Promise<string | null> {
    if (this.#external) return this.#external.accessToken();
    return this.mode === 'token' ? this.#sessionToken : null;
  }

  /**
   * The session Better Auth's client read, or nobody's. Cookie mode: the browser has one cookie for all its tabs, so it
   * may not be the one known here, nor the one the realtime connection was opened with.
   */
  #sessionRead(session: string | null, user: string | null): void {
    const before = this.#session;
    const sameUser = user !== null && user === this.#user;
    if (before === null || this.mode === 'cookie') [this.#session, this.#user] = [session, user];
    if (this.mode !== 'cookie') return;
    if (before === null) {
      this.#connection.userRead(user);
    } else if (session !== before) {
      this.#connection.sessionChanged(session !== null);
      if (!sameUser) this.#ended(); // else they logged in again
    }
  }

  /** After a login or a logout: the token (token mode), and the realtime connection, which follows the session. */
  #setSession(token: string | null, user: string | null = null): void {
    if (this.mode === 'token') this.#sessionToken = token;
    // The same session given again (renewed, the name changed): the connection stays.
    const session = sessionOf(token);
    if (session !== null && session === this.#session) return;
    [this.#session, this.#user] = [session, user];
    this.#connection.sessionChanged(token !== null);
  }
}

/** Better Auth's endpoints after which nobody is logged in; the last one, a guest's (docs/auth/plugins.md). */
const LOGOUTS = ['/api/auth/sign-out', '/api/auth/delete-user', '/api/auth/delete-anonymous-user'];

/**
 * Creates a client. See {@link ClientOptions}. `createClient<Database>`, with the types `unobase types` writes
 * (docs/database/types.md), knows the project's SQL functions; without them, results are `unknown`.
 */
export function createClient<D = AnyDatabase>(
  options: ClientOptions & { auth: 'external' },
): UnobaseClient<D> & { readonly external: ExternalLogin };
export function createClient<D = AnyDatabase>(options?: ClientOptions): UnobaseClient<D>;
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
