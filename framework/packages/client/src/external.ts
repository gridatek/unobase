import type { AuthConfig, User } from './client.js';
import { toError, UnobaseError } from './errors.js';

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
   * page: `access_denied`; the login server refused the login, or didn't answer), or null.
   */
  loginError(): Promise<{ code: string; message: string } | null>;
  /** The logged-in user, their roles those of the token; null when not logged in. */
  user(): Promise<User | null>;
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
export class ExternalSession implements ExternalLogin {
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
      /**
       * 'token': another one for the same user, or the first one the page has. 'ended': logged out without logout(): in
       * another tab, on the login server, or the refresh was refused. 'replaced': another user logged in, in another tab.
       */
      changed: (change: 'login' | 'token' | 'logout' | 'ended' | 'replaced') => void;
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
        if (storageArea === this.#storage && (key === this.#key || key === null)) this.#follow();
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
    // Whose request it is: who is logged in when the app makes it, the page still loading or not.
    const before = this.token;
    await this.#ready;
    if (this.#tokens && this.#tokens.expiresAt - Date.now() < REFRESH_BEFORE_MS / 2) await this.#refresh();
    // Another user logged in meanwhile, in another tab: the request isn't theirs.
    return before && this.token && !sameUser(before, this.token) ? before : this.token;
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
      const code = params.get('code');
      let tokens: TokenSet | undefined;
      try {
        history.replaceState(null, '', pending.returnTo);
        if (code) {
          tokens = await this.#token(await this.#loginServer(), {
            grant_type: 'authorization_code',
            code,
            redirect_uri: pending.redirectUri,
            code_verifier: pending.verifier,
          });
        }
      } catch (e) {
        this.#loginError = { code: e instanceof UnobaseError ? e.code : 'login_failed', message: (e as Error).message };
      }
      if (tokens) {
        this.#save(tokens);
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
    this.#follow();
    if (this.#tokens !== before) return;
    if (!before.refreshToken) {
      const remaining = before.expiresAt - Date.now();
      if (remaining <= 0) this.#loggedOut();
      else if (Number.isFinite(remaining)) this.#schedule(remaining);
      return;
    }
    let tokens: TokenSet;
    try {
      const form = { grant_type: 'refresh_token', refresh_token: before.refreshToken };
      tokens = { ...before, ...(await this.#token(await this.#loginServer(), form)) };
    } catch (e) {
      // The answer is about who was logged in, not another user since.
      this.#follow();
      if (this.#tokens !== before) return;
      const refused = e instanceof UnobaseError && e.status >= 400 && e.status < 500 && e.status !== 429;
      if (refused) this.#loggedOut();
      else this.#schedule(REFRESH_AGAIN_MS);
      return;
    }
    // A logout meanwhile stays one, and another login too.
    this.#follow();
    if (this.#tokens !== before) return;
    // A Unobase login server's refresh token outlives its session, and then gives tokens that don't name it.
    if (sessionId(before) && !sessionId(tokens)) return this.#loggedOut();
    this.#save(tokens);
    this.deps.changed('token');
  }

  /**
   * The tokens as another tab of the app left them: refreshed, logged in, or logged out. The browser tells it a moment
   * later: also read before changing them here.
   */
  #follow(): void {
    if (!this.#storage) return;
    const tokens = this.#saved();
    const before = this.#tokens;
    if (tokens?.accessToken === before?.accessToken) return;
    if (!tokens) return this.#loggedOut();
    this.#use(tokens);
    if (!before) this.deps.changed('login');
    else this.deps.changed(sameUser(before.accessToken, tokens.accessToken) ? 'token' : 'replaced');
  }

  async #token(server: LoginServer, form: Record<string, string>): Promise<TokenSet> {
    const response = await this.deps.fetch(server.tokenEndpoint, {
      method: 'POST',
      credentials: 'omit',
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
    // A long-lived token can outlast the largest delay supported by setTimeout.
    this.#timer = setTimeout(() => void this.#refresh(), Math.min(delayMs, 2_147_483_647));
  }

  #loggedOut(): void {
    this.#clear();
    this.deps.changed('ended');
  }

  /**
   * The backend refused the access token (401): a new one with the refresh token, or logged out. The token to try again
   * with, or null: another user's isn't one.
   */
  async refused(token: string): Promise<string | null> {
    this.#follow();
    if (this.#tokens?.accessToken === token) {
      if (this.#tokens.refreshToken) await this.#refresh();
      else this.#loggedOut();
    }
    const now = this.token;
    return now && now !== token && sameUser(now, token) ? now : null;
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
const sessionId = (tokens: TokenSet): unknown => claim(tokens.accessToken, 'sid');

/** Two access tokens of one user; false when they don't say whose they are. */
function sameUser(a: string, b: string): boolean {
  const user = claim(a, 'sub');
  return a === b || (user !== undefined && user === claim(b, 'sub'));
}

/** What an access token says, when it is a JWT. */
function claim(accessToken: string, name: 'sid' | 'sub'): unknown {
  try {
    const payload = accessToken.split('.')[1] ?? '';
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
