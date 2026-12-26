import { ApiError, type FeatureContext, type Feature } from '@unobase/core';
import { checkOptions, type Context, DOCS, openCors } from '@unobase/core/internal';
import type { BetterAuthPlugin } from 'better-auth';

import { clientAddress, proxyHeader } from './address.ts';
import { CLIENT_ADDRESS_HEADER } from './better-auth.ts';
import { ExternalAuth } from './external.ts';
import { checkPlugins } from './plugins.ts';
import { authRoutes, OPENID_CONFIGURATION, withLoginCode } from './routes.ts';
import { AuthService } from './service.ts';

declare module '@unobase/core' {
  interface FeatureContext {
    /** Default mode's accounts and sessions (the auth feature); null in external mode. */
    auth?: AuthService | null;
    /** External mode (docs/auth/external-auth.md, the auth feature): the login server's tokens. Null in default mode. */
    external?: ExternalAuth | null;
  }
}

/** What a session that must still pass two-factor can reach (docs/auth/two-factor.md, "Requiring it"). */
const twoFactorPending = (path: string) =>
  path === '/api/auth/get-session' ||
  path === '/api/auth/sign-out' ||
  path === '/api/auth/config' ||
  path === '/api/auth/admin/stop-impersonating' ||
  // An app's login goes to the login page (better-auth.ts).
  path === '/api/auth/oauth2/authorize' ||
  // Turning it on needs a confirmed address.
  path === '/api/auth/send-verification-email' ||
  path === '/api/auth/verify-email' ||
  path.startsWith('/api/auth/two-factor/');

/** The login server's endpoints that apps call from their own origin (with a code or a token, never a cookie). */
const LOGIN_SERVER_CORS = [
  OPENID_CONFIGURATION,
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

export interface AuthOptions {
  /** Better Auth's plugins, its own or anyone's (docs/auth/plugins.md): organizations, usernames, API keys… */
  plugins?: readonly BetterAuthPlugin[];
}

/**
 * The auth feature (docs/auth/authentication.md): accounts and sessions (default mode), or a login server's tokens (external
 * mode), and this app as a login server. It gives `backend.sessions`, which every request reads.
 */
export function auth(options: AuthOptions = {}): Feature {
  checkOptions('auth', options, { plugins: true });
  const plugins = options.plugins ?? [];
  checkPlugins(plugins);
  return {
    name: 'auth',
    // Better Auth's endpoints check the session themselves; ours, with getCurrentUserOrThrow.
    isOpen: (path) => path.startsWith('/api/auth/'),
    // Logging in again must work with a token that was refused.
    allowsRefusedToken: (path) => path.startsWith('/api/auth/'),

    setup(backend) {
      const { config, db, sessionEvents } = backend;
      const external = config.auth.external ? new ExternalAuth(db, config.auth.external) : null;
      const service = external ? null : new AuthService(db, config, { plugins, admin: backend.features.has('admin') });
      if (external && plugins.length > 0) {
        backend.log("auth({ plugins }): off in external mode, the login server has the accounts");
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

    before({ app, external }) {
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
      // only reaches what gets it there. The live channels' socket, which isn't a route, has the same rule.
      app.use('*', async (c, next) => {
        const user = c.get('user');
        if (user && c.get('twoFactorMissing') && !twoFactorPending(c.req.path)) {
          throw new ApiError(
            403,
            'two_factor_required',
            user.twoFactor
              ? 'Enter a code from your authenticator app first'
              : 'Your role requires two-factor authentication: set it up first',
          );
        }
        await next();
      });
    },

    routes: authFeatureRoutes,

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

function authFeatureRoutes(backend: FeatureContext): void {
  const { app, config, external } = backend;
  const auth = backend.auth ?? null;
  if (external) {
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
    return;
  }
  if (!auth) return;
  // Said once: the proxy's address would stand for every visitor's.
  let checkProxy = config.auth.rateLimit.enabled && !config.clientAddressHeader;
  // The request's headers for Better Auth, with the browser's address, for its limits: found here, whatever the browser
  // sent in that header.
  const headersOf = (c: Context) => {
    const headers = new Headers(c.req.raw.headers);
    headers.delete(CLIENT_ADDRESS_HEADER);
    const address = clientAddress(c, config.clientAddressHeader);
    const proxy = checkProxy ? proxyHeader(c) : undefined;
    if (proxy) {
      checkProxy = false;
      backend.log(
        `warning: a proxy passes the requests on (${proxy}), and backend.client-address-header isn't set: all the visitors ` +
          `share the login limits of one address (${DOCS}/auth/login-server.md#limits-per-address)`,
      );
    }
    if (address) headers.set(CLIENT_ADDRESS_HEADER, address);
    // Node's fetch sends this one alone, a browser never does: Better Auth would want a page's Origin from a script.
    if (!headers.has('sec-fetch-site')) headers.delete('sec-fetch-mode');
    return headers;
  };
  authRoutes(app, auth, config);
  // Everything else under /api/auth is Better Auth's (docs/auth/better-auth.md): its endpoints, its plugins' and the project's.
  app.on(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], '/api/auth/*', async (c) => {
    const headers = headersOf(c);
    // Read here, within the limit: Better Auth has none.
    const { url, method, signal } = c.req.raw;
    const body =
      method === 'GET' || method === 'HEAD' ? null : ((await c.req.bytes()) as Uint8Array<ArrayBuffer>);
    const answer = await auth.betterAuth.handler(new Request(url, { method, headers, body, signal }));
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
