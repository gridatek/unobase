import { setTimeout as wait } from 'node:timers/promises';

import { ApiError, type FeatureContext, type Feature } from '@unobase/core';
import { checkOptions, clientAddress, type Context, DOCS, openCors } from '@unobase/core/internal';
import type { BetterAuthPlugin } from 'better-auth';

import { CLIENT_ADDRESS_HEADER } from './better-auth.ts';
import { ExternalAuth } from './external.ts';
import type { VerifyOldPassword } from './passwords.ts';
import { checkPlugins } from './plugins.ts';
import { authRoutes, withLoginCode } from './routes.ts';
import { PASSWORD_LOGINS, twoFactorRequired } from './rules.ts';
import { AuthService } from './service.ts';

declare module '@unobase/core' {
  interface FeatureContext {
    /** Default mode's accounts and sessions (the auth feature); null in external mode. */
    auth?: AuthService | null;
    /** External mode (docs/auth/external-auth.md, the auth feature): the login server's tokens. Null in default mode. */
    external?: ExternalAuth | null;
  }
}

/** The login server's endpoints that apps call from their own origin (with a code or a token, never a cookie). */
const LOGIN_SERVER_CORS = [
  '/api/auth/.well-known/openid-configuration',
  '/api/auth/oauth2/token',
  '/api/auth/oauth2/userinfo',
  '/api/auth/oauth2/revoke',
  '/api/auth/jwks',
];

/** The login server's pages the browser visits: their answer `{ redirect, url }` becomes the redirect itself. */
const LOGIN_SERVER_PAGES = new Set([
  '/api/auth/oauth2/authorize',
  '/api/auth/oauth2/end-session',
  '/api/auth/oauth2/end-session/confirm',
]);

/** External mode (docs/auth/external-auth.md): where the login server says a session ended (back-channel logout). */
const BACKCHANNEL_LOGOUT = '/api/auth/backchannel-logout';

/** The endpoints that delete a user: theirs, and an admin's. */
const DELETIONS = new Set(['/api/auth/delete-user', '/api/auth/delete-user/callback', '/api/auth/admin/remove-user']);

export interface AuthOptions {
  /** Better Auth's plugins, its own or anyone's (docs/auth/plugins.md): organizations, usernames, API keys… */
  plugins?: readonly BetterAuthPlugin[];
  /**
   * The users brought over from another app, with their passwords (docs/auth/existing-users.md): whether `password` is the one
   * of `hash`, which isn't Better Auth's. It is asked until the first login, which replaces the hash.
   */
  verifyOldPassword?: VerifyOldPassword;
}

/** How long a refused login takes while there are passwords of another app, or a multiple of it. */
const REFUSED_LOGIN_MS = 1000;

/**
 * The auth feature (docs/auth/authentication.md): accounts and sessions (default mode), or a login server's tokens (external
 * mode), and this app as a login server. It gives `backend.sessions`, which every request reads.
 */
export function auth(options: AuthOptions = {}): Feature {
  checkOptions('auth', options, { plugins: true, verifyOldPassword: true });
  const { verifyOldPassword } = options;
  const plugins = options.plugins ?? [];
  checkPlugins(plugins);
  return {
    name: 'auth',
    // External mode's endpoints: Better Auth's are answered before (`before`).
    isOpen: (path) => path.startsWith('/api/auth/'),
    // Logging in again must work with a token that was refused.
    allowsRefusedToken: (path) => path.startsWith('/api/auth/'),

    setup(backend) {
      const { config, db, sessionEvents } = backend;
      const external = config.auth.external ? new ExternalAuth(db, config.auth.external) : null;
      const service = external ? null : new AuthService(db, config, { plugins, verifyOldPassword, admin: backend.features.has('admin') });
      const off = [...(plugins.length > 0 ? ['plugins'] : []), ...(verifyOldPassword ? ['verifyOldPassword'] : [])];
      if (external && off.length > 0) {
        backend.log(`auth({ ${off.join(', ')} }): off in external mode, the login server has the accounts`);
      }
      backend.sessions = external ?? service!;
      backend.auth = service;
      if (service) backend.authEndpoints = () => service.describeEndpoints();
      backend.external = external;
      service?.onLogout((key) => sessionEvents.logout(key));
      // A session of the login server ended (back-channel logout, on any instance): its connections close now.
      external?.onSessionsEnded(() => sessionEvents.ended());
    },

    first({ app, config }) {
      // The login server's endpoints for apps on other origins (docs/auth/login-server.md).
      if (config.auth.loginServer) {
        app.use('*', openCors(LOGIN_SERVER_CORS));
      }
    },

    before(backend) {
      const { app, auth, external } = backend;
      // Better Auth's endpoints find the session themselves: before the backend looks for it.
      if (auth) betterAuthRoutes(backend, auth, verifyOldPassword !== undefined);
      // External mode: the login server has the accounts, so the auth endpoints but these are not served (404).
      if (external) {
        app.use('/api/auth/*', async (c, next) => {
          if (c.req.path !== '/api/auth/get-session' && c.req.path !== '/api/auth/config' && c.req.path !== BACKCHANNEL_LOGOUT) {
            throw ApiError.notFound(`Not found: the login server has the accounts (${DOCS}/auth/external-auth.md)`);
          }
          await next();
        });
      }
    },

    guard({ app }) {
      // Roles that require two-factor (docs/auth/two-factor.md): a session of such a user that hasn't passed a second step
      // reaches nothing. Better Auth's endpoints (rules.ts) and realtime's connection have the same rule.
      app.use('*', async (c, next) => {
        const user = c.get('user');
        if (user && c.get('twoFactorMissing')) throw twoFactorRequired(user.twoFactor);
        await next();
      });
    },

    routes: externalRoutes,

    async start({ auth, external, config, features, log }) {
      // External mode (docs/auth/external-auth.md): no start without the login server's keys.
      if (external) {
        await external.start();
        log(`auth = external, issuer ${external.issuer}`);
      }
      await auth?.checkTables();
      if (auth && !features.has('email')) {
        log(
          `no email() feature: the accounts' emails (a forgotten password, a confirmed address) wait until a backend has it (${DOCS}/features/email.md)`,
        );
      }
      // The login server (docs/auth/login-server.md): its signing key before the first token.
      if (auth && config.auth.loginServer) {
        await auth.startLoginServer();
        log(`login server = on, issuer ${config.backendUrl}/api/auth`);
      }
    },

    async stop({ external }) {
      await external?.stop();
    },
    // Better Auth's own connections: a login in progress uses them.
    async close({ auth }) {
      await auth?.close();
    },
  };
}

/** External mode's (docs/auth/external-auth.md). */
function externalRoutes({ app, external }: FeatureContext): void {
  if (!external) return;
  app.get('/api/auth/config', (c) => c.json(external.frontendConfig));
  // As Better Auth answers it: null for a visitor.
  app.get('/api/auth/get-session', (c) => {
    const user = c.get('user');
    if (!user) return c.json(null);
    const { twoFactor, ...given } = user;
    return c.json({ user: { ...given, twoFactorEnabled: twoFactor }, session: { userId: user.id } });
  });
  app.post(BACKCHANNEL_LOGOUT, async (c) => {
    const form = await c.req.parseBody().catch((e: unknown): Record<string, unknown> => {
      if (e instanceof ApiError) throw e;
      return {};
    });
    await external.backchannelLogout(form['logout_token']);
    c.header('Cache-Control', 'no-store');
    return c.body(null, 200);
  });
}

/** Default mode's: Better Auth's endpoints, and what it has none for. `oldPasswords`: some users may have the hash of another app. */
function betterAuthRoutes(backend: FeatureContext, auth: AuthService, oldPasswords: boolean): void {
  const { app, config } = backend;
  // The request's headers for Better Auth, with the browser's address, for its limits: found here, whatever the browser
  // sent in that header.
  const headersOf = (c: Context) => {
    const headers = new Headers(c.req.raw.headers);
    headers.delete(CLIENT_ADDRESS_HEADER);
    // The token exchange uses the grant alone. WebKit on Windows can include an ambient cookie
    // even on a fetch with credentials omitted between localhost ports.
    if (config.auth.loginServer && c.req.method === 'POST' && c.req.path === '/api/auth/oauth2/token') {
      headers.delete('Cookie');
    }
    const address = config.auth.rateLimit.enabled ? c.state.address!() : clientAddress(c, config.clientAddressHeader);
    if (address) headers.set(CLIENT_ADDRESS_HEADER, address);
    // Node's fetch sends this one alone, a browser never does: Better Auth would want a page's Origin from a script.
    if (!headers.has('sec-fetch-site')) headers.delete('sec-fetch-mode');
    return headers;
  };
  authRoutes(app, auth, config);
  // Everything else under /api/auth is Better Auth's (docs/auth/better-auth.md): its endpoints, its plugins' and the project's.
  app.on(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], '/api/auth/*', async (c) => {
    const began = performance.now();
    const headers = headersOf(c);
    // Read here, within the limit: Better Auth has none.
    const { url, method, signal } = c.req.raw;
    const body =
      method === 'GET' || method === 'HEAD' ? null : ((await c.req.bytes()) as Uint8Array<ArrayBuffer>);
    let answer;
    try {
      answer = await auth.betterAuth.handler(new Request(url, { method, headers, body, signal }));
    } catch (e) {
      // A row of the project keeps the user: nothing was deleted (Better Auth does it in a transaction).
      const { code, constraint_name: constraint } = e as { code?: string; constraint_name?: string };
      if (!DELETIONS.has(c.req.path) || (code !== '23503' && code !== '23001')) throw e;
      console.warn(`Unobase: an account can't be deleted: ${constraint} keeps its rows (${DOCS}/auth/account.md)`);
      return c.json({ code: 'ACCOUNT_IN_USE', message: 'The account cannot be deleted: some of its data must be kept' }, 409);
    }
    // The other app's hash takes another time than Better Auth's: the answer would tell whose it is, so who has an account.
    if (oldPasswords && answer.status === 401 && c.req.path.slice('/api/auth'.length) in PASSWORD_LOGINS) {
      await wait(REFUSED_LOGIN_MS - ((performance.now() - began) % REFUSED_LOGIN_MS));
    }
    const response = await withLoginCode(answer, auth, config);
    // The login server's pages are visited by the browser: its answer `{ redirect, url }` becomes the redirect itself,
    // with the cookies it sets (logging out clears the session's). The consent page's call keeps it: the client goes.
    if (LOGIN_SERVER_PAGES.has(c.req.path) && response.headers.get('content-type')?.includes('application/json')) {
      const body = (await response
        .clone()
        .json()
        .catch(() => null)) as { redirect?: unknown; url?: unknown } | null;
      if (body?.redirect === true && typeof body.url === 'string') {
        const headers = new Headers(response.headers);
        headers.delete('content-type');
        headers.delete('content-length');
        headers.set('Location', body.url);
        return c.newResponse(null, { status: 302, headers });
      }
    }
    // Through the context, so the headers set before (CORS) are kept: a Response returned as is would drop them.
    return c.newResponse(response.body, response);
  });
}
