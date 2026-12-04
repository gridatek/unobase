/**
 * Monobase TypeScript client: talks to a Monobase backend over HTTP (/auth, /rpc, /storage, /custom).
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
export class MonobaseError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'MonobaseError';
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

export class MonobaseClient<
  F extends RpcFunctions<F> = AnyRpcFunctions,
> implements Transport {
  readonly auth: AuthApi;
  readonly storage: StorageApi;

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
      throw new Error('Monobase client: no fetch implementation available');
    this.fetchFn = f.bind(globalThis);
    this.auth = new AuthApi(this);
    this.storage = new StorageApi(this);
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

  /** Sends a request and returns the raw response; throws {@link MonobaseError} if it is not 2xx. */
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
      if (e instanceof MonobaseError && e.status === 401) return null;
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

/** Creates a client. See {@link ClientOptions}. */
export function createClient<F extends RpcFunctions<F> = AnyRpcFunctions>(
  options: ClientOptions = {},
): MonobaseClient<F> {
  return new MonobaseClient<F>(options);
}

function isNamed(file: Blob): file is Blob & { name: string } {
  const name = (file as { name?: unknown }).name;
  return typeof name === 'string' && name !== '';
}

async function toError(response: Response): Promise<MonobaseError> {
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
  return new MonobaseError(response.status, code, message);
}
