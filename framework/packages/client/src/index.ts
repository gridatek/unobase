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

import { endpointShape, readJson, type Values, type ValueShape, writeJson, writeValue } from './values.js';

export type { Values, ValueShape } from './values.js';

export interface User {
  id: string;
  email: string;
  /** The user confirmed their email address (the link of the verification email). */
  emailVerified: boolean;
  /** Theirs to change ({@link AuthApi.updateUser}), or a login provider's; empty when not given. */
  name: string;
  /** Their picture's address, or null. */
  image: string | null;
  /** The user's app roles (e.g. `admin`), sorted. Given from SQL only (docs/auth/authentication.md). */
  roles: string[];
  /** Two-factor authentication is on: logins ask for a code (docs/auth/two-factor.md). */
  twoFactor: boolean;
}

export interface Session {
  user: User;
  token: string;
}

/**
 * A login waiting for its second step (docs/auth/two-factor.md): no session yet. Ask for a code from the authenticator
 * app (or a recovery code) and pass both to {@link AuthApi.verifyTwoFactor}. The ticket works once, for 5 minutes.
 */
export interface TwoFactorChallenge {
  twoFactorRequired: true;
  ticket: string;
}

/** What a login answers: the session, or a two-factor challenge when two-factor is on for the account. */
export type LoginResult = Session | TwoFactorChallenge;

/** A code from the authenticator app, or one of the recovery codes. */
export type SecondFactor = { code: string } | { recoveryCode: string };

/** The ways to log in the backend offers (`GET /auth/providers`): the buttons to show. */
export interface LoginProviders {
  /** Email and password login is on (`auth.password-login`). */
  password: boolean;
  /** Login with a code sent by email is on (`auth.email-login.enabled`): {@link AuthApi.emailLogin}. */
  emailLogin: boolean;
  /** Passkeys are on (`auth.passkeys.enabled`): {@link PasskeysApi}. Check {@link PasskeysApi.supported} too. */
  passkeys: boolean;
  /** Two-factor authentication is on (`auth.two-factor.enabled`): {@link TwoFactorApi}. */
  twoFactor: boolean;
  /** The login providers that are on: `id` for {@link AuthApi.loginWith}, `name` for the button. */
  providers: { id: string; name: string }[];
}

/** One way the logged-in user can log in: `credential` (the password) or a provider (`google`, `oidc`, …). */
export interface LoginMethod {
  id: string;
  provider: string;
  createdAt: Temporal.Instant;
}

/** A login server's consent page (docs/auth/login-server.md): the app of another company asking for the user's data. */
export interface ConsentRequest {
  clientId: string;
  /** The app's name, as registered. */
  name: string;
  /** What it asks for: `openid`, `profile` (the name), `email`, `offline_access` (staying logged in). */
  scopes: string[];
}

/** Where the user is logged in (docs/auth/account.md). */
export interface UserSession {
  id: string;
  /** This one. */
  current: boolean;
  createdAt: Temporal.Instant;
  /** To the day. */
  lastSeenAt: Temporal.Instant;
  expiresAt: Temporal.Instant;
  ipAddress: string | null;
  /** The browser or app, as it names itself. */
  userAgent: string | null;
}

/** An app of another company the user allowed on a login server's consent page. */
export interface Consent {
  clientId: string;
  name: string;
  scopes: string[];
  allowedAt: Temporal.Instant;
}

/** One of the logged-in user's passkeys (docs/auth/passwordless.md). */
export interface Passkey {
  id: string;
  /** Given when added, else the password manager or platform that made it, else "Passkey". */
  name: string;
  createdAt: Temporal.Instant;
  lastUsedAt: Temporal.Instant | null;
}

/** A signup: no `token`, and no session, when the backend requires a confirmed address first. */
export interface Signup {
  user: User;
  token?: string;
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
  createdAt: Temporal.Instant;
}

export interface UploadOptions {
  /** The file name; required for a Blob that is not a File. */
  name?: string;
  /** Anyone can read it, without logging in (e.g. a profile picture). Default `false`. */
  public?: boolean;
}

/**
 * Describes the exposed SQL functions of a project, to type `client.rpc`:
 *
 * ```ts
 * interface Functions {
 *   create_project: { args: { project_name: string }; returns: ProjectRow };
 *   list_my_projects: { args: {}; returns: ProjectRow[] };
 * }
 * const client = createClient<Functions>();
 * ```
 */
export type RpcFunctions<F = Record<string, unknown>> = {
  [K in keyof F]: { args: object; returns: unknown };
};

/** Used when no function map is given: any name, any arguments, `unknown` result. */
export type AnyRpcFunctions = Record<string, { args: object; returns: unknown }>;

/**
 * Describes the project's own endpoints (its backend's openapi.yaml, docs/database/openapi.md), to type `client.get/post/put/patch/
 * delete`. Generated by `unobase types`:
 *
 * ```ts
 * interface Endpoints {
 *   'GET /custom/project-stats': { path: '/custom/project-stats'; body: never; returns: ProjectStats };
 * }
 * const client = createClient<Functions, Endpoints>();
 * ```
 */
export type Endpoints<E = Record<string, unknown>> = {
  [K in keyof E]: { path: string; body: unknown; returns: unknown };
};

/** Used when no endpoint map is given: every path goes through the untyped overloads. */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export type NoEndpoints = {};

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** The path types of the endpoints with this method. */
export type EndpointPath<E extends Endpoints<E>, M extends HttpMethod> = {
  [K in keyof E]: K extends `${M} ${string}` ? E[K]['path'] : never;
}[keyof E];

/** The endpoint with this method whose path type matches the path. */
type EndpointFor<E extends Endpoints<E>, M extends HttpMethod, P extends string> = {
  [K in keyof E]: K extends `${M} ${string}` ? (P extends E[K]['path'] ? E[K] : never) : never;
}[keyof E];

/** The result of an endpoint. */
export type EndpointResult<E extends Endpoints<E>, M extends HttpMethod, P extends string> = EndpointFor<
  E,
  M,
  P
>['returns'];

/** Paths of the endpoint map are refused by the untyped overloads, so that a wrong body or result type is an error. */
type Unlisted<E extends Endpoints<E>, M extends HttpMethod, P extends string> =
  P extends EndpointPath<E, M> ? never : unknown;

/** The body argument of an endpoint: none when it takes no body. */
type EndpointBody<E extends Endpoints<E>, M extends HttpMethod, P extends string> = [
  EndpointFor<E, M, P>['body'],
] extends [never]
  ? []
  : [body: EndpointFor<E, M, P>['body']];

/**
 * - `cookie`, `token`: the backend's own sessions (default mode, docs/auth/authentication.md).
 * - `external`: the backend's login server (docs/auth/external-auth.md): {@link AuthApi.login} goes there and back; its
 *   access token is sent as a Bearer token and refreshed before it expires.
 */
export type AuthMode = 'cookie' | 'token' | 'external';

/** How to log in to the backend (`GET /auth/config`). */
export type AuthConfig =
  | { mode: 'default' }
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
   * `publicUrl(path)` is `<storageUrl>/<path>`. Default: the backend, `<backendUrl>/storage/public`.
   */
  storageUrl?: string;
  /** Default: `cookie` in a browser, `token` elsewhere. `external` for a backend in external mode. */
  auth?: AuthMode;
  /**
   * Initial session token (token mode), e.g. one saved from an earlier login. External mode: an access token got
   * elsewhere (a script, a test), used as is, without login or refresh.
   */
  token?: string | null;
  /** External mode: the frontend's client at the login server. Default: the backend's (`GET /auth/config`). */
  clientId?: string;
  /**
   * External mode: where the login server sends the browser back, registered at the login server. Default: the
   * app's root, `<origin>/`; the client then goes back to the page that called {@link AuthApi.login}.
   */
  redirectUri?: string;
  /** Custom `fetch` implementation. Default: the global `fetch`. */
  fetch?: typeof fetch;
  /** WebSocket implementation for live channels. Default: the global `WebSocket` (browsers, Node 22+). */
  WebSocket?: WebSocketFactory;
  /**
   * Where the results hold values JSON can't carry: the `values` map `unobase types` writes next to the types
   * (docs/database/types.md). With it, dates and times are Temporal values, bigint a number, numeric its exact text,
   * as the types say. The framework's own results (files, passkeys…) are read so without it.
   */
  values?: Values;
}

/** The framework's results that hold dates: read as Temporal values, as the client's types say. */
const FRAMEWORK_VALUES: Values = {
  functions: {},
  endpoints: {
    'GET /auth/passkeys': [{ createdAt: 'instant', lastUsedAt: 'instant' }],
    'POST /auth/passkeys/register': { createdAt: 'instant', lastUsedAt: 'instant' },
    'PATCH /auth/passkeys/{id}': { createdAt: 'instant', lastUsedAt: 'instant' },
    'GET /auth/sessions': [{ createdAt: 'instant', lastSeenAt: 'instant', expiresAt: 'instant' }],
    'GET /auth/consents': [{ allowedAt: 'instant' }],
    'GET /auth/list-accounts': [{ createdAt: 'instant' }],
    'GET /storage/files': [{ createdAt: 'instant' }],
    'POST /storage/files': { createdAt: 'instant' },
  },
};

/**
 * An error answered by the backend: `{"error": code, "message": ...}` with an HTTP status. `constraint`: the name of the
 * SQL constraint that refused a value (a unique one: the value is taken), if one did.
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

type RpcArgs<F extends RpcFunctions<F>, K extends keyof F> = object extends F[K]['args']
  ? [args?: F[K]['args'], options?: RpcOptions]
  : [args: F[K]['args'], options?: RpcOptions];

/** How a function is called: its method, one the function answers (`@method` in its SQL comment; none: POST). */
export interface RpcOptions {
  /**
   * POST by default. GET sends the arguments in the query string (an array: its name repeated; an empty one, its name
   * with no value); the others, a JSON body.
   */
  method?: 'GET' | 'QUERY' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
}

export type RequestBody = object | FormData | Blob | undefined;

/** What AuthApi and StorageApi need from the client. */
interface Transport {
  /** Where public files are read from (ClientOptions.storageUrl). */
  readonly storageUrl: string;
  /** The backend's URL (ClientOptions.backendUrl), for the pages the browser opens. */
  readonly backendUrl: string;
  readonly mode: AuthMode;
  /** The session token (token mode). */
  token: string | null;
  request<T>(method: string, path: string, body?: RequestBody, shape?: ValueShape): Promise<T>;
  send(method: string, path: string, body?: RequestBody): Promise<Response>;
  setSession(session: Session | null): void;
  /** External mode's login (docs/auth/external-auth.md); null in the other modes. */
  readonly external: ExternalLogin | null;
  /** A handler for a session that ends without logout(); returns a remover. */
  onLoggedOut(handler: () => void): () => void;
}

export class UnobaseClient<
  F extends RpcFunctions<F> = AnyRpcFunctions,
  E extends Endpoints<E> = NoEndpoints,
> implements Transport {
  readonly auth: AuthApi;
  readonly storage: StorageApi;
  /** Realtime events (SSE): `client.realtime.on('user', 'project_created', handler)`. */
  readonly realtime: RealtimeApi;

  readonly backendUrl: string;
  readonly storageUrl: string;
  private readonly fetchFn: typeof fetch;
  /** The generated values map (ClientOptions.values). */
  private readonly values: Values | undefined;
  readonly mode: AuthMode;
  private sessionToken: string | null;
  /** External mode's login and access token (docs/auth/external-auth.md); null in the other modes. */
  readonly external: ExternalLogin | null;

  constructor(options: ClientOptions = {}) {
    this.backendUrl = (options.backendUrl ?? '').replace(/\/+$/, '');
    this.storageUrl = (options.storageUrl || `${this.backendUrl}/storage/public`).replace(/\/+$/, '');
    this.mode = options.auth ?? (typeof document === 'undefined' ? 'token' : 'cookie');
    this.sessionToken = options.token ?? null;
    this.values = options.values;
    const f = options.fetch ?? globalThis.fetch;
    if (!f) throw new Error('Unobase client: no fetch implementation available');
    this.fetchFn = f.bind(globalThis);
    this.external =
      this.mode === 'external'
        ? new ExternalLogin({
            backendUrl: this.backendUrl,
            fetch: this.fetchFn,
            clientId: options.clientId,
            redirectUri: options.redirectUri,
            token: options.token ?? null,
            changed: (change) => {
              if (change === 'token') this.realtime.tokenChanged();
              else this.realtime.sessionChanged(change === 'login');
              if (change === 'ended') this.#ended();
            },
          })
        : null;
    this.auth = new AuthApi(this);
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
        token: () => (this.external ? this.external.token : this.mode === 'token' ? this.sessionToken : null),
      },
    );
  }

  /**
   * The current session token (token mode; always `null` in cookie mode), or external mode's access token.
   */
  get token(): string | null {
    return this.external ? this.external.token : this.sessionToken;
  }

  set token(value: string | null) {
    this.sessionToken = value;
  }

  /**
   * Calls an exposed SQL function (a function in the `fn` schema): `POST /rpc/<name>`, or another of the methods it
   * answers (`{ method: 'GET' }`, the function's `@method`).
   */
  rpc<K extends keyof F & string>(name: K, ...[args, options]: RpcArgs<F, K>): Promise<F[K]['returns']> {
    const path = `/rpc/${encodeURIComponent(name)}`;
    const method = options?.method ?? 'POST';
    // Its result's dates, bigint and numeric, as the generated map says.
    const shape = this.values?.functions[name];
    if (method !== 'GET') return this.request<F[K]['returns']>(method, path, args ?? {}, shape);
    // GET: the arguments in the query string, an array as its name repeated.
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(args ?? {})) {
      if (value === undefined || value === null) continue;
      // An empty array: its name with no value (`?tags=`), which the backend reads as [].
      if (Array.isArray(value) && value.length === 0) query.append(key, '');
      for (const item of Array.isArray(value) ? value : [value]) query.append(key, String(writeValue(item)));
    }
    const search = query.toString();
    return this.request<F[K]['returns']>('GET', search ? `${path}?${search}` : path, undefined, shape);
  }

  /**
   * GET on a backend path, e.g. a custom endpoint: `client.get('/custom/project-stats')`. Typed by the endpoint map
   * (createClient<Functions, Endpoints>); any other path: `client.get<T>(path)`.
   */
  get<P extends EndpointPath<E, 'GET'>>(path: P): Promise<EndpointResult<E, 'GET', P>>;
  get<T = unknown, P extends string = string>(path: P & Unlisted<E, 'GET', P>): Promise<T>;
  get(path: string): Promise<unknown> {
    return this.request('GET', path);
  }

  /** POST on a backend path, e.g. a custom endpoint; typed like {@link get}. */
  post<P extends EndpointPath<E, 'POST'>>(
    path: P,
    ...body: EndpointBody<E, 'POST', P>
  ): Promise<EndpointResult<E, 'POST', P>>;
  post<T = unknown, P extends string = string>(path: P & Unlisted<E, 'POST', P>, body?: RequestBody): Promise<T>;
  post(path: string, body?: unknown): Promise<unknown> {
    return this.request('POST', path, body as RequestBody);
  }

  /** PUT on a backend path; typed like {@link get}. */
  put<P extends EndpointPath<E, 'PUT'>>(
    path: P,
    ...body: EndpointBody<E, 'PUT', P>
  ): Promise<EndpointResult<E, 'PUT', P>>;
  put<T = unknown, P extends string = string>(path: P & Unlisted<E, 'PUT', P>, body?: RequestBody): Promise<T>;
  put(path: string, body?: unknown): Promise<unknown> {
    return this.request('PUT', path, body as RequestBody);
  }

  /** PATCH on a backend path; typed like {@link get}. */
  patch<P extends EndpointPath<E, 'PATCH'>>(
    path: P,
    ...body: EndpointBody<E, 'PATCH', P>
  ): Promise<EndpointResult<E, 'PATCH', P>>;
  patch<T = unknown, P extends string = string>(path: P & Unlisted<E, 'PATCH', P>, body?: RequestBody): Promise<T>;
  patch(path: string, body?: unknown): Promise<unknown> {
    return this.request('PATCH', path, body as RequestBody);
  }

  /** DELETE on a backend path; typed like {@link get}. */
  delete<P extends EndpointPath<E, 'DELETE'>>(
    path: P,
    ...body: EndpointBody<E, 'DELETE', P>
  ): Promise<EndpointResult<E, 'DELETE', P>>;
  delete<T = unknown, P extends string = string>(path: P & Unlisted<E, 'DELETE', P>, body?: RequestBody): Promise<T>;
  delete(path: string, body?: unknown): Promise<unknown> {
    return this.request('DELETE', path, body as RequestBody);
  }

  /**
   * Sends a request and parses the JSON answer (`undefined` for an empty answer, e.g. 204), its dates, bigint and
   * numeric read as `shape` says: by default the framework's endpoints', else the generated map's for this path.
   */
  async request<T>(method: string, path: string, body?: RequestBody, shape?: ValueShape): Promise<T> {
    const response = await this.send(method, path, body);
    const text = await response.text();
    const found = shape ?? endpointShape(FRAMEWORK_VALUES, method, path) ?? endpointShape(this.values, method, path);
    return readJson(text, found) as T;
  }

  /** Sends a request and returns the raw response; throws {@link UnobaseError} if it is not 2xx. */
  async send(method: string, path: string, body?: RequestBody, retried = false): Promise<Response> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    let payload: BodyInit | undefined;
    if (body instanceof FormData || body instanceof Blob) {
      payload = body;
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      // Temporal values as PostgreSQL reads them (BC years, negative durations).
      payload = writeJson(body);
    }
    const bearer = await this.bearer();
    if (bearer) headers['Authorization'] = `Bearer ${bearer}`;

    const response = await this.fetchFn(this.backendUrl + path, {
      method,
      headers,
      body: payload,
      credentials: this.mode === 'cookie' ? 'include' : 'omit',
    });
    // The backend refused the token (expired, or its session ended: docs/auth/authentication.md). /auth/* answers 401 for
    // other reasons (a wrong password, /auth/me logged out): not a refused token.
    if (response.status === 401 && bearer && !path.startsWith('/auth/')) {
      if (this.external) {
        if (!retried && (await this.external.refused(bearer))) return this.send(method, path, body, true);
      } else if (this.sessionToken === bearer) {
        this.setSession(null);
        this.#ended();
      }
    }
    if (!response.ok) throw await toError(response);
    return response;
  }

  readonly #loggedOutHandlers = new Set<() => void>();

  /** Called when the session ends without logout(): see {@link AuthApi.onLoggedOut}. */
  onLoggedOut(handler: () => void): () => void {
    this.#loggedOutHandlers.add(handler);
    return () => this.#loggedOutHandlers.delete(handler);
  }

  #ended(): void {
    for (const handler of [...this.#loggedOutHandlers]) {
      try {
        handler();
      } catch (e) {
        console.error('Unobase client: an onLoggedOut handler failed', e);
      }
    }
  }

  /** The token to send: token mode's session token, or external mode's access token (refreshed when near expiry). */
  private async bearer(): Promise<string | null> {
    if (this.external) return this.external.accessToken();
    return this.mode === 'token' ? this.sessionToken : null;
  }

  /** Called by {@link AuthApi} after signup/login/logout. */
  setSession(session: Session | null): void {
    this.sessionToken = this.mode === 'token' && session ? session.token : null;
    this.realtime.sessionChanged(session !== null);
  }

  /** Opens a long-lived GET (the realtime stream) with the session; throws {@link UnobaseError} if it is not 2xx. */
  private async open(path: string, extraHeaders: Record<string, string>, signal: AbortSignal): Promise<Response> {
    const headers: Record<string, string> = { ...extraHeaders };
    const bearer = await this.bearer();
    if (bearer) headers['Authorization'] = `Bearer ${bearer}`;
    const response = await this.fetchFn(this.backendUrl + path, {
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

/** The browser's WebAuthn, as the client uses it: its JSON helpers (Chrome 129, Safari 18, Firefox 119). */
interface WebAuthnJson {
  parseCreationOptionsFromJSON(options: unknown): PublicKeyCredentialCreationOptions;
  parseRequestOptionsFromJSON(options: unknown): PublicKeyCredentialRequestOptions;
}

/**
 * Two-factor authentication (docs/auth/two-factor.md) for the logged-in user: codes from an authenticator app (Google
 * Authenticator, 1Password…), and 10 single-use recovery codes. The password is needed when the account has one;
 * without one, a login less than a day old (`session_not_fresh` otherwise).
 */
export class TwoFactorApi {
  constructor(private readonly client: Transport) {}

  /**
   * A new secret: `otpauthUrl` for a QR code, `secret` to type by hand. Nothing is on until {@link enable} gets a
   * code from it.
   */
  setup(password?: string): Promise<{ otpauthUrl: string; secret: string }> {
    return this.client.request('POST', '/auth/two-factor/setup', password === undefined ? {} : { password });
  }

  /** A code from the new secret turns it on. The 10 recovery codes: show them once, the user keeps them. */
  async enable(code: string): Promise<string[]> {
    const { recoveryCodes } = await this.client.request<{
      recoveryCodes: string[];
    }>('POST', '/auth/two-factor/enable', { code });
    return recoveryCodes;
  }

  /** Turns it off, with a current code or a recovery code. */
  disable(factor: SecondFactor, password?: string): Promise<void> {
    return this.client.request<void>('POST', '/auth/two-factor/disable', {
      ...factor,
      ...(password === undefined ? {} : { password }),
    });
  }

  /** 10 new recovery codes, with a current code; the old ones stop working. */
  async recoveryCodes(code: string, password?: string): Promise<string[]> {
    const { recoveryCodes } = await this.client.request<{
      recoveryCodes: string[];
    }>('POST', '/auth/two-factor/recovery-codes', {
      code,
      ...(password === undefined ? {} : { password }),
    });
    return recoveryCodes;
  }
}

/**
 * Passkeys (docs/auth/passwordless.md): adding one to the logged-in user, logging in with one, and managing them. Uses the
 * browser's own WebAuthn API. The device asks for Face ID, a fingerprint or the PIN; a user who cancels gets the
 * browser's `NotAllowedError`.
 */
export class PasskeysApi {
  constructor(private readonly client: Transport) {}

  /** False where the browser can't make or use passkeys (old browsers, outside a browser): hide the buttons. */
  get supported(): boolean {
    const credential = (globalThis as { PublicKeyCredential?: Partial<WebAuthnJson> }).PublicKeyCredential;
    return (
      typeof credential?.parseCreationOptionsFromJSON === 'function' &&
      typeof globalThis.navigator?.credentials?.create === 'function'
    );
  }

  /** Adds a passkey made by this device (or its password manager). Needs a confirmed address and a recent login. */
  async add(options: { name?: string } = {}): Promise<Passkey> {
    const start = await this.client.request<{ options: unknown; flow: string }>(
      'POST',
      '/auth/passkeys/register/options',
      {},
    );
    const publicKey = webAuthn().parseCreationOptionsFromJSON(start.options);
    const credential = await navigator.credentials.create({ publicKey });
    return this.client.request<Passkey>('POST', '/auth/passkeys/register', {
      response: toJson(credential),
      flow: start.flow,
      ...(options.name ? { name: options.name } : {}),
    });
  }

  /** Logs in with a passkey: the device offers the ones it has for this app; no email to type. */
  async login(): Promise<Session> {
    const start = await this.client.request<{ options: unknown; flow: string }>(
      'POST',
      '/auth/passkeys/login/options',
      {},
    );
    const publicKey = webAuthn().parseRequestOptionsFromJSON(start.options);
    const credential = await navigator.credentials.get({ publicKey });
    const session = await this.client.request<Session>('POST', '/auth/passkeys/login', {
      response: toJson(credential),
      flow: start.flow,
    });
    this.client.setSession(session);
    return session;
  }

  /** The logged-in user's passkeys, oldest first. */
  list(): Promise<Passkey[]> {
    return this.client.request<Passkey[]>('GET', '/auth/passkeys');
  }

  rename(id: string, name: string): Promise<Passkey> {
    return this.client.request<Passkey>('PATCH', `/auth/passkeys/${encodeURIComponent(id)}`, { name });
  }

  /** Removes a passkey. Never the user's only way to log in (`last_login_method`). */
  remove(id: string): Promise<void> {
    return this.client.request<void>('DELETE', `/auth/passkeys/${encodeURIComponent(id)}`);
  }
}

function webAuthn(): WebAuthnJson {
  const credential = (globalThis as { PublicKeyCredential?: Partial<WebAuthnJson> }).PublicKeyCredential;
  if (typeof credential?.parseCreationOptionsFromJSON !== 'function') {
    throw new Error('This browser does not support passkeys');
  }
  return credential as WebAuthnJson;
}

/** The credential as JSON, for the backend (the browser's PublicKeyCredential.toJSON()). */
function toJson(credential: Credential | null): object {
  if (!credential) throw new Error('No passkey was chosen');
  return (credential as Credential & { toJSON(): object }).toJSON();
}

export class AuthApi {
  /** Passkeys (docs/auth/passwordless.md): {@link PasskeysApi}. */
  readonly passkeys: PasskeysApi;
  readonly twoFactor: TwoFactorApi;

  constructor(private readonly client: Transport) {
    this.passkeys = new PasskeysApi(client);
    this.twoFactor = new TwoFactorApi(client);
  }

  #loggedIn(result: LoginResult): LoginResult {
    if (!('ticket' in result)) this.client.setSession(result);
    return result;
  }

  /**
   * Creates an account and logs in, and sends the verification email. When the backend requires a confirmed address
   * (`auth.require-verified-email`), there is no session yet: no `token` in the answer.
   */
  async signup(email: string, password: string, options: { name?: string } = {}): Promise<Signup> {
    const signup = await this.client.request<Signup>('POST', '/auth/signup', {
      email,
      password,
      ...(options.name !== undefined && { name: options.name }),
    });
    if (signup.token !== undefined) {
      this.client.setSession({ user: signup.user, token: signup.token });
    }
    return signup;
  }

  /**
   * With two-factor on for the account: a {@link TwoFactorChallenge}, no session yet (then
   * {@link verifyTwoFactor}).
   */
  login(email: string, password: string): Promise<LoginResult>;
  /**
   * External mode (docs/auth/external-auth.md): the browser leaves for the login server's page and comes back logged in,
   * to the current page or `redirect` (a path of the app). The login server knows the user already when another app
   * logged them in: it sends the browser straight back. Never resolves: the page leaves.
   */
  login(options?: { redirect?: string }): Promise<never>;
  async login(emailOrOptions?: string | { redirect?: string }, password?: string): Promise<LoginResult> {
    if (typeof emailOrOptions !== 'string') {
      if (!this.client.external)
        throw new Error('Unobase client: login() without a password is for external mode (auth: "external")');
      return this.client.external.login(emailOrOptions?.redirect);
    }
    const email = emailOrOptions;
    return this.#loggedIn(
      await this.client.request<LoginResult>('POST', '/auth/login', {
        email,
        password,
      }),
    );
  }

  /**
   * The second step (docs/auth/two-factor.md). With the ticket of a {@link TwoFactorChallenge}: the session. With
   * `null`, on a logged-in session (when the user's role requires two-factor and the login skipped it): the same
   * session, now allowed everywhere. Throws `invalid_code`, `invalid_ticket` (log in again) or
   * `too_many_attempts`.
   */
  async verifyTwoFactor(ticket: string | null, factor: SecondFactor): Promise<Session> {
    const session = await this.client.request<Session>('POST', '/auth/two-factor/verify', {
      ...(ticket === null ? {} : { ticket }),
      ...factor,
    });
    this.client.setSession(session);
    return session;
  }

  /**
   * Ends the session on the backend and forgets it locally. External mode: forgets the tokens and ends the login
   * server's session (its page, then back to the app): logged out of every app.
   */
  async logout(): Promise<void> {
    if (this.client.external) {
      await this.client.external.logout();
      return;
    }
    try {
      await this.client.request<void>('POST', '/auth/logout');
    } finally {
      this.client.setSession(null);
    }
  }

  /**
   * Called when the session ends without {@link logout}: the backend refused the token (the user logged out on another
   * device or, in external mode, on the login server: docs/auth/external-auth.md), or the refresh was refused. Show the
   * login. Returns a remover.
   *
   * ```ts
   * client.auth.onLoggedOut(() => user.set(null));
   * ```
   *
   * Token and external modes; in cookie mode the backend can't tell a stale cookie from no login, so calls just
   * answer as for a visitor.
   */
  onLoggedOut(handler: () => void): () => void {
    return this.client.onLoggedOut(handler);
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

  /**
   * Confirms the email address, with the token of the verification email's link (the `token` query parameter of the
   * app's `/verify-email` page). No login needed. Throws `invalid_token` for a used or expired link.
   */
  verifyEmail(token: string): Promise<User> {
    return this.client.request<User>('POST', '/auth/verify-email', { token });
  }

  /** Changes the user's name, their picture (an http(s) address, or null), or both. Answers the user. */
  updateUser(changes: { name?: string; image?: string | null }): Promise<User> {
    return this.client.request<User>('PATCH', '/auth/me', changes);
  }

  /**
   * Changes the password: the current one (`password`) and the new one. The user's other sessions end; an email tells
   * them. A user without a password (a login provider's, a passkey's) sets one without `password`, with a login less
   * than a day old. Throws `password_required`, `invalid_password`, `weak_password` or `session_not_fresh`.
   */
  changePassword(change: { password?: string; newPassword: string }): Promise<void> {
    return this.client.request<void>('POST', '/auth/change-password', change);
  }

  /**
   * Emails a link to the new address: opening it changes the address ({@link verifyEmail}, on the app's `/verify-email`
   * page). `password`: as {@link changePassword}.
   */
  changeEmail(change: { email: string; password?: string }): Promise<void> {
    return this.client.request<void>('POST', '/auth/change-email', change);
  }

  /** Where the user is logged in, the last seen first. */
  sessions(): Promise<UserSession[]> {
    return this.client.request<UserSession[]>('GET', '/auth/sessions');
  }

  /** Logs out one session, by its `id` from {@link sessions}. */
  endSession(id: string): Promise<void> {
    return this.client.request<void>('DELETE', `/auth/sessions/${encodeURIComponent(id)}`);
  }

  /** Logs out every session of the user but this one. */
  endOtherSessions(): Promise<void> {
    return this.client.request<void>('DELETE', '/auth/sessions');
  }

  /**
   * Deletes the account and what belongs to it, for good: ask first. `password`: as {@link changePassword}; with
   * two-factor on, a `code` (or `recoveryCode`) too. Throws `account_in_use` when the app must keep some of its data.
   */
  async deleteAccount(proof: { password?: string; code?: string; recoveryCode?: string } = {}): Promise<void> {
    await this.client.request<void>('POST', '/auth/delete-account', proof);
    this.client.setSession(null);
  }

  /** Sends the verification email again to the logged-in user (`too_many_requests` within a minute). */
  resendVerification(): Promise<void> {
    return this.client.request<void>('POST', '/auth/resend-verification');
  }

  /** Emails a password reset link, if an account has this address (it never says whether one does). */
  forgotPassword(email: string): Promise<void> {
    return this.client.request<void>('POST', '/auth/forgot-password', {
      email,
    });
  }

  /**
   * Sends a login code by email (docs/auth/passwordless.md): 6 digits, valid 15 minutes, and a link to the app's
   * `/email-login?email=…&code=…` page. Succeeds whether the address has an account or not; at most one email a
   * minute per address.
   */
  emailLogin(email: string): Promise<void> {
    return this.client.request<void>('POST', '/auth/email-login', { email });
  }

  /**
   * Logs in with the code of the email, typed by the user or read from the link's page. An unknown address gets its
   * account; the address is confirmed. Throws `invalid_code`, `code_expired` or `too_many_attempts` (5 wrong codes).
   * With two-factor on for the account: a {@link TwoFactorChallenge}, as {@link login}.
   */
  async verifyEmailLogin(login: { email: string; code: string }): Promise<LoginResult> {
    return this.#loggedIn(await this.client.request<LoginResult>('POST', '/auth/email-login/verify', login));
  }

  /** How to log in to the backend: its own accounts (`default`), or a login server (`external`, docs/auth/external-auth.md). */
  config(): Promise<AuthConfig> {
    return this.client.request<AuthConfig>('GET', '/auth/config');
  }

  /**
   * A login server's login page (docs/auth/login-server.md): the app that sent the user here to log in (its client id), or
   * null when the page wasn't opened by one.
   */
  loginRequest(): { clientId: string } | null {
    if (onConsentPage()) return null;
    return signedRequest();
  }

  /**
   * A login server's consent page, `/consent` (docs/auth/login-server.md): an app of another company (registered as not
   * trusted) asks for the user's data. Answers which app (its name) and what it asks for (`openid`, `profile`,
   * `email`, `offline_access`), or null when the page wasn't opened by one. Needs the session cookie (cookie mode).
   */
  async consentRequest(): Promise<ConsentRequest | null> {
    if (!onConsentPage()) return null;
    const request = signedRequest();
    if (!request) return null;
    const app = await this.client.request<{ client_name?: string }>(
      'GET',
      `/auth/oauth2/public-client?${new URLSearchParams({ client_id: request.clientId })}`,
    );
    const scopes = (new URLSearchParams(browserLocation()?.search ?? '').get('scope') ?? '')
      .split(' ')
      .filter((scope) => scope !== '');
    return {
      clientId: request.clientId,
      name: app.client_name ?? request.clientId,
      scopes,
    };
  }

  /**
   * The consent page's answer: allowed, the browser goes on to the app, logged in (and the page isn't shown again for
   * it); refused, back to the app, which isn't logged in (`loginError()` there: `access_denied`).
   */
  async consent(accept: boolean): Promise<void> {
    const page = browserLocation();
    if (!page) throw new Error('Unobase client: the consent page runs in a browser');
    const answer = await this.client.request<{ url?: string }>('POST', '/auth/oauth2/consent', {
      accept,
      oauth_query: page.search.replace(/^\?/, ''),
    });
    if (typeof answer.url !== 'string') {
      throw new UnobaseError(502, 'login_failed', 'The login server gave no address to go back to');
    }
    page.assign(answer.url);
  }

  /** A login server: the apps of other companies the user allowed on the consent page. */
  consents(): Promise<Consent[]> {
    return this.client.request<Consent[]>('GET', '/auth/consents');
  }

  /** A login server: takes back what the user allowed an app; it asks again at the next login. */
  withdrawConsent(clientId: string): Promise<void> {
    return this.client.request<void>('DELETE', `/auth/consents/${encodeURIComponent(clientId)}`);
  }

  /**
   * External mode: why the last login came back without logging in, on the app's page it came back to (the user
   * refused the consent page: `access_denied`), or null.
   */
  async loginError(): Promise<{ code: string; message: string } | null> {
    return (await this.client.external?.loginError()) ?? null;
  }

  /**
   * A login server's login page (docs/auth/login-server.md), once logged in (or already): back to the app that sent the
   * user here, which gets its tokens. Answers false, doing nothing, when the page wasn't opened by an app. Needs a
   * session cookie (cookie mode).
   */
  continueLogin(): boolean {
    const page = browserLocation();
    if (!page || !this.loginRequest()) return false;
    const params = new URLSearchParams(page.search);
    for (const name of [...params.keys()]) {
      if (name === 'sig' || name === 'exp' || name.startsWith('ba_')) params.delete(name);
    }
    page.assign(`${this.client.backendUrl}/auth/oauth2/authorize?${params}`);
    return true;
  }

  /** The ways to log in the backend offers: email and password, and the login providers (docs/auth/social-login.md). */
  providers(): Promise<LoginProviders> {
    return this.client.request<LoginProviders>('GET', '/auth/providers');
  }

  /**
   * Logs in with a provider (`google`, `github`, `oidc`, … from {@link providers}): the browser leaves for the
   * provider's page, then comes back to `redirect`, a path of the app (default `/`), logged in. On an error, back to
   * the app's `/login?error=<code>` (e.g. `account_not_linked`: log in with the password, then link the provider).
   * In token mode, the app's page gets `?login_code=`: call {@link completeLogin} there. Answers the URL it opens;
   * without a browser (`location`), opening it is the caller's job (e.g. a mobile app's auth session).
   */
  loginWith(provider: string, options: { redirect?: string } = {}): string {
    // On a login server's login page, back to it: continueLogin() then sends the user on to the app.
    const page = browserLocation();
    const back = this.loginRequest() && page ? page.pathname + page.search : '/';
    const query = new URLSearchParams({ redirect: options.redirect ?? back });
    if (this.client.mode === 'token') query.set('mode', 'token');
    const url = `${this.client.backendUrl}/auth/providers/${encodeURIComponent(provider)}/login?${query}`;
    browserLocation()?.assign(url);
    return url;
  }

  /**
   * Token mode: ends a provider login on the app's page it came back to. Exchanges the one-time `login_code` of the
   * URL (default: the current page; valid one minute, once) for the session, and removes it from the address bar.
   * Answers null when the URL has no code.
   */
  async completeLogin(url?: string): Promise<Session | null> {
    const location = browserLocation();
    const page = new URL(url ?? location?.href ?? '', 'http://localhost');
    const code = page.searchParams.get('login_code');
    if (!code) return null;
    if (url === undefined && location && typeof history !== 'undefined') {
      page.searchParams.delete('login_code');
      history.replaceState(history.state, '', page.pathname + page.search + page.hash);
    }
    const { session } = await this.client.request<{
      session: { token: string };
    }>('POST', '/auth/one-time-token/verify', { token: code });
    this.client.token = session.token;
    const user = await this.client.request<User>('GET', '/auth/me');
    const result = { user, token: session.token };
    this.client.setSession(result);
    return result;
  }

  /** The logged-in user's ways to log in: the password (`credential`) and the linked providers. */
  async loginMethods(): Promise<LoginMethod[]> {
    const accounts = await this.client.request<{ id: string; providerId: string; createdAt: Temporal.Instant }[]>(
      'GET',
      '/auth/list-accounts',
    );
    return accounts.map((a) => ({
      id: a.id,
      provider: a.providerId,
      createdAt: a.createdAt,
    }));
  }

  /**
   * Links a provider to the logged-in user (cookie mode, in a browser): the browser leaves for the provider's page,
   * then comes back to `redirect` (default: this page). The provider's email must be the user's; an account of that
   * provider linked to someone else is refused (`?error=account_already_linked_to_different_user`).
   */
  async link(provider: string, options: { redirect?: string } = {}): Promise<string> {
    const location = browserLocation();
    const back = new URL(options.redirect ?? location?.href ?? '/', location?.href ?? 'http://localhost').toString();
    const { url } = await this.client.request<{ url: string }>('POST', '/auth/link-social', {
      provider,
      callbackURL: back,
      errorCallbackURL: back,
    });
    location?.assign(url);
    return url;
  }

  /** Removes a way to log in, by its `id` from {@link loginMethods}. Never the last one (`failed_to_unlink_last_account`). */
  async unlink(id: string): Promise<void> {
    await this.client.request<unknown>('POST', '/auth/unlink-account', {
      accountId: id,
    });
  }

  /**
   * Sets a new password, with the token of the reset email's link (the `token` query parameter of the app's
   * `/reset-password` page). Every session of the account ends: log in again.
   */
  resetPassword(token: string, password: string): Promise<void> {
    return this.client.request<void>('POST', '/auth/reset-password', {
      token,
      password,
    });
  }
}

export class StorageApi {
  constructor(private readonly client: Transport) {}

  /**
   * Uploads a file: private, or public with `{ public: true }` (then shown with {@link publicUrl}). The second
   * argument may be the name alone (required for a Blob that is not a File).
   */
  upload(file: Blob, options?: string | UploadOptions): Promise<StoredFile> {
    const { name, public: isPublic } = typeof options === 'string' ? { name: options } : (options ?? {});
    const form = new FormData();
    const fileName = name ?? (isNamed(file) ? file.name : 'file');
    form.append('file', file, fileName);
    if (isPublic) form.append('public', 'true');
    return this.client.request<StoredFile>('POST', '/storage/files', form);
  }

  /**
   * The URL of a public file, for an `<img src>` or a link: read straight from the storage when `storageUrl` is
   * set (no backend, no login), otherwise from the backend.
   */
  publicUrl(path: string): string {
    return `${this.client.storageUrl}/${path.split('/').map(encodeURIComponent).join('/')}`;
  }

  /** My files, newest first. */
  list(): Promise<StoredFile[]> {
    return this.client.request<StoredFile[]>('GET', '/storage/files');
  }

  /** Downloads one of my files (public or not). */
  async download(id: string): Promise<Blob> {
    return (await this.client.send('GET', `/storage/files/${encodeURIComponent(id)}`)).blob();
  }

  delete(id: string): Promise<void> {
    return this.client.request<void>('DELETE', `/storage/files/${encodeURIComponent(id)}`);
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
 * Realtime events over Server-Sent Events (`GET /realtime/events`, docs/features/realtime.md): one stream for all the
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

  private readonly socket: LiveSocket;

  constructor(
    private readonly transport: StreamTransport,
    socketTransport: SocketTransport,
  ) {
    this.socket = new LiveSocket(socketTransport, (error) => {
      for (const handler of [...this.errorHandlers]) handler(error);
    });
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
   * with it when the backend closes it, at the old token's expiry.
   */
  tokenChanged(): void {
    this.socket.tokenChanged();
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
      if (e instanceof UnobaseError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) {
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
    signal.addEventListener('abort', () => void reader.cancel().catch(() => undefined), { once: true });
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
        if (entry.event === '*' || entry.event === message.event) entry.handler(message);
      }
    }
  }
}

/** A broadcast received on a live channel (docs/features/realtime.md, "Live channels"). */
export interface LiveMessage<P = unknown> {
  /** The channel as joined, e.g. `room:lobby`. */
  channel: string;
  event: string;
  payload: P;
  /** The sender's user id. */
  from: string;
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
  /** `ws(s)://…/realtime/socket`. */
  socketUrl(): string;
  createSocket(url: string): WebSocketLike;
  /** The token to send in an `auth` message (token mode), or null (cookie mode: the cookie logs in). */
  token(): string | null;
}

const ERROR_STATUS: Record<string, number> = {
  unauthorized: 401,
  channel_forbidden: 403,
  payload_too_large: 413,
  rate_limited: 429,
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
   * Sends to everyone else in the channel (also the user's other tabs and devices). Returns false when it couldn't
   * be sent (not joined yet, or disconnected): live messages are not queued.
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

  /** Errors about this channel: `channel_forbidden` (403), `payload_too_large` (413), `rate_limited` (429)… */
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
    const members = this.presence;
    for (const handler of [...this.presenceHandlers]) handler(members, change);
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
    for (const entry of [...this.handlers]) {
      if (entry.event === '*' || entry.event === message.event) entry.handler(message);
    }
  }

  /** @internal */
  setJoined(presence: PresenceMember[] = []): void {
    this.joined = true;
    const leaves = this.presence.map(({ key, user }) => ({ key, user }));
    this.members.clear();
    for (const member of presence) this.members.set(member.key, member);
    this.emitPresence({ joins: presence, leaves });
    if (this.tracked !== undefined)
      this.socket.send({
        type: 'track',
        channel: this.name,
        state: this.tracked,
      });
    for (const handler of [...this.joinedHandlers]) handler();
  }

  /** @internal */
  fail(error: UnobaseError): void {
    if (error.code === 'channel_forbidden') {
      this.reset();
      this.refused = true;
    }
    for (const handler of [...this.errorHandlers]) handler(error);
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
  private loggedOut = false;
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
    this.loggedOut = false;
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
  tokenChanged(): void {
    const token = this.transport.token();
    if (token && this.ws && this.ready) this.ws.send(JSON.stringify({ type: 'auth', token }));
  }

  sessionChanged(loggedIn: boolean): void {
    this.disconnect();
    this.loggedOut = !loggedIn;
    if (loggedIn && this.channels.size > 0) this.connect();
  }

  private connect(): void {
    if (this.loggedOut) return;
    const ws = this.transport.createSocket(this.transport.socketUrl());
    this.ws = ws;
    ws.onopen = () => {
      const token = this.transport.token();
      if (token) ws.send(JSON.stringify({ type: 'auth', token }));
      this.startPings(ws);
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
      if (event.code === 4401) {
        this.loggedOut = true;
        this.onError(new UnobaseError(401, 'unauthorized', event.reason || 'Not logged in'));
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
 * Reads the frontend's `config.json` before the app starts, relative to the page's base URL:
 * `createClient({ backendUrl: (await loadConfig()).backendUrl })`. Each deployment writes its own file (a CI step, the
 * Docker image at startup, or by hand), so the same build works everywhere. No file (404, or the HTML page a static
 * host returns instead) means the defaults: the backend on the same origin.
 */
export async function loadConfig(
  url = 'config.json',
  fetchFn: typeof fetch = globalThis.fetch.bind(globalThis),
): Promise<FrontendConfig> {
  const target = typeof document === 'undefined' ? url : new URL(url, document.baseURI).toString();
  const response = await fetchFn(target, { cache: 'no-store' });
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
 * Creates a client. See {@link ClientOptions}. Untyped, its results are what JSON gives. Typed (`createClient<Fns,
 * Endpoints>`, the maps `unobase types` writes), it is given the values map written with them, `values`: the types
 * say Temporal values, bigint numbers and numeric strings, which only the map delivers (docs/database/types.md). A map
 * written by hand, without such values, passes `values: { functions: {}, endpoints: {} }`.
 */
export function createClient(options?: ClientOptions): UnobaseClient;
export function createClient<F extends RpcFunctions<F>, E extends Endpoints<E> = NoEndpoints>(
  options: ClientOptions & { values: Values },
): UnobaseClient<F, E>;
export function createClient<F extends RpcFunctions<F> = AnyRpcFunctions, E extends Endpoints<E> = NoEndpoints>(
  options: ClientOptions = {},
): UnobaseClient<F, E> {
  return new UnobaseClient<F, E>(options);
}

/** `ws(s)://<host>/realtime/socket` from the backend URL (same origin when it is empty). */
function socketUrl(backendUrl: string): string {
  const base = backendUrl || (typeof location === 'undefined' ? '' : location.origin);
  if (!base) throw new Error('Unobase client: backendUrl is required for live channels outside a browser');
  return base.replace(/^http/, 'ws') + '/realtime/socket';
}

function isNamed(file: Blob): file is Blob & { name: string } {
  const name = (file as { name?: unknown }).name;
  return typeof name === 'string' && name !== '';
}

/** The browser's address, when there is one. */
function browserLocation(): Location | null {
  return typeof location === 'undefined' ? null : location;
}

/** A login server's page opened by an app: its signed query (`client_id`, …, `sig`). */
function signedRequest(): { clientId: string } | null {
  const params = new URLSearchParams(browserLocation()?.search ?? '');
  const clientId = params.get('client_id');
  return clientId && params.get('sig') ? { clientId } : null;
}

function onConsentPage(): boolean {
  return /\/consent\/?$/.test(browserLocation()?.pathname ?? '');
}

async function toError(response: Response): Promise<UnobaseError> {
  let code = 'http_error';
  let message = `Request failed (${response.status})`;
  let constraint: string | undefined;
  try {
    const body = (await response.json()) as {
      error?: string;
      code?: string;
      message?: string;
      constraint?: string;
    };
    // Unobase answers { error, message }; Better Auth's endpoints (login providers) { code, message }.
    code = body.error || body.code?.toLowerCase() || code;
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
  refreshToken: string | null;
  idToken: string | null;
  /** Milliseconds since the epoch. */
  expiresAt: number;
}

/** The login server, from the backend's `/auth/config` and the server's discovery document. */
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
/** Refresh this long before the access token expires. */
const REFRESH_BEFORE_MS = 30_000;

/**
 * External mode's login (docs/auth/external-auth.md): the authorization code flow with PKCE, as a public client, at the
 * backend's login server (Keycloak, any OpenID Connect provider). The tokens are kept for the browser tab
 * (sessionStorage), the access token refreshed before it expires. A page load checks the login server's session with a
 * refresh: logged out of another app, logged out here.
 */
class ExternalLogin {
  #tokens: TokenSet | null = null;
  #server: Promise<LoginServer> | null = null;
  #refreshing: Promise<void> | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  readonly #ready: Promise<void>;
  #loginError: { code: string; message: string } | null = null;

  constructor(
    private readonly deps: {
      backendUrl: string;
      fetch: typeof fetch;
      clientId: string | undefined;
      redirectUri: string | undefined;
      token: string | null;
      /** 'ended': logged out without logout(): the login server's session ended, or the refresh was refused. */
      changed: (change: 'login' | 'token' | 'logout' | 'ended') => void;
    },
  ) {
    if (deps.token) {
      // Given as is (a script, a test): no login, no refresh.
      this.#tokens = {
        accessToken: deps.token,
        refreshToken: null,
        idToken: null,
        expiresAt: Infinity,
      };
      this.#ready = Promise.resolve();
    } else {
      this.#ready = this.#start().catch(() => this.#clear());
    }
  }

  /** Why the login that came back on this page didn't log in, or null. */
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

  async login(returnTo: string | undefined): Promise<never> {
    const storage = sessionStorageOrNull();
    if (!storage || typeof location === 'undefined') {
      throw new Error('Unobase client: external mode logs in from a browser (or give it an access token: token)');
    }
    const server = await this.#loginServer();
    const verifier = randomString();
    const pending: PendingLogin = {
      state: randomString(),
      verifier,
      redirectUri: this.#redirectUri(),
      returnTo: returnTo ?? location.pathname + location.search + location.hash,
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
    const idToken = this.#tokens?.idToken ?? null;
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

  /** On page load: the end of a login (`?code=…&state=…`), or the tokens kept for this tab, checked. */
  async #start(): Promise<void> {
    const storage = sessionStorageOrNull();
    if (!storage || typeof location === 'undefined') return;
    const params = new URLSearchParams(location.search);
    const pending = parse<PendingLogin>(storage.getItem(PENDING_KEY));
    if (pending && params.get('state') === pending.state) {
      storage.removeItem(PENDING_KEY);
      history.replaceState(null, '', pending.returnTo);
      const code = params.get('code');
      if (!code) {
        // Cancelled, or refused (?error=…): the user said no on the consent page, for example.
        const error = params.get('error');
        if (error)
          this.#loginError = {
            code: error,
            message: params.get('error_description') ?? error,
          };
        return;
      }
      const server = await this.#loginServer();
      await this.#token(server, {
        grant_type: 'authorization_code',
        code,
        redirect_uri: pending.redirectUri,
        code_verifier: pending.verifier,
      });
      this.deps.changed('login');
      return;
    }
    const saved = parse<TokenSet>(storage.getItem(TOKENS_KEY));
    if (!saved) return;
    this.#tokens = saved;
    await this.#refresh();
    if (this.#tokens) this.deps.changed('login');
  }

  /** A new access token with the refresh token; the login server's session ended: logged out. Once at a time. */
  #refresh(): Promise<void> {
    if (!this.#refreshing) {
      this.#refreshing = (async () => {
        const refreshToken = this.#tokens?.refreshToken;
        if (!refreshToken) {
          if (this.#tokens && this.#tokens.expiresAt <= Date.now()) this.#loggedOut();
          return;
        }
        try {
          await this.#token(await this.#loginServer(), {
            grant_type: 'refresh_token',
            refresh_token: refreshToken,
          });
          this.deps.changed('token');
        } catch (e) {
          if (e instanceof UnobaseError && e.status >= 400 && e.status < 500) this.#loggedOut();
          else this.#schedule(10_000); // the login server can't be reached: try again
        }
      })().finally(() => (this.#refreshing = null));
    }
    return this.#refreshing;
  }

  async #token(server: LoginServer, form: Record<string, string>): Promise<void> {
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
    this.#tokens = {
      accessToken: body['access_token'],
      refreshToken:
        typeof body['refresh_token'] === 'string' ? body['refresh_token'] : (this.#tokens?.refreshToken ?? null),
      idToken: typeof body['id_token'] === 'string' ? body['id_token'] : (this.#tokens?.idToken ?? null),
      expiresAt: Date.now() + expiresIn * 1000,
    };
    sessionStorageOrNull()?.setItem(TOKENS_KEY, JSON.stringify(this.#tokens));
    this.#schedule(Math.max(this.#tokens.expiresAt - Date.now() - REFRESH_BEFORE_MS, 5_000));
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
    sessionStorageOrNull()?.removeItem(TOKENS_KEY);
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
      const config = (await get(`${this.deps.backendUrl}/auth/config`)) as AuthConfig;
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

function sessionStorageOrNull(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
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
