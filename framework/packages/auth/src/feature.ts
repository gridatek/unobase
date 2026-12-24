import { ApiError, type FeatureContext, type Feature } from '@unobase/core';
import { checkOptions, type Context, openCors, readToken, requireUser } from '@unobase/core/internal';
import type { AuthContext, BetterAuthPlugin } from 'better-auth';

import { clientAddress } from './address.ts';
import { CLIENT_ADDRESS_HEADER, LOGIN_SERVER_PATHS, SOCIAL_PATHS } from './better-auth.ts';
import { ExternalAuth } from './external.ts';
import { fromAllowedOrigin } from './origin.ts';
import { pluginPaths, projectPlugins } from './plugins.ts';
import { authRoutes, refusal } from './routes.ts';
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
const TWO_FACTOR_PENDING_PATHS = new Set([
  '/auth/me',
  '/auth/logout',
  '/auth/providers',
  '/auth/two-factor/setup',
  '/auth/two-factor/enable',
  '/auth/two-factor/verify',
]);

/** The login server's discovery document (docs/auth/login-server.md): its issuer is the backend's URL + `/auth`. */
const OPENID_CONFIGURATION = '/auth/.well-known/openid-configuration';

/** The login server's endpoints that apps call from their own origin (with a code or a token, never a cookie). */
const LOGIN_SERVER_CORS = [
  OPENID_CONFIGURATION,
  '/auth/oauth2/token',
  '/auth/oauth2/userinfo',
  '/auth/oauth2/revoke',
  '/auth/jwks',
];

/** The login server's pages the browser visits: their answer `{ redirect, url }` becomes the redirect itself. */
const LOGIN_SERVER_PAGES = new Set(['/auth/oauth2/authorize', '/auth/oauth2/end-session']);

/** The login server's endpoints that use the login server's own session (the cookie): its pages, and the consent page's. */
const LOGIN_SERVER_SESSION = new Set([...LOGIN_SERVER_PAGES, '/auth/oauth2/consent', '/auth/oauth2/public-client']);

/** External mode (docs/auth/external-auth.md): where the login server says a session ended (back-channel logout). */
const BACKCHANNEL_LOGOUT = '/auth/backchannel-logout';

/** The auth paths open without a session. */
export function isAuthOpenPath(path: string): boolean {
  return (
    path === '/auth/signup' ||
    path === '/auth/login' ||
    path === '/auth/logout' ||
    // How the frontend logs in: default mode, or the login server of external mode (docs/auth/external-auth.md).
    path === '/auth/config' ||
    // Opened from the links in emails, maybe on another device (docs/auth/authentication.md).
    path === '/auth/verify-email' ||
    path === '/auth/forgot-password' ||
    path === '/auth/reset-password' ||
    // Login providers (docs/auth/social-login.md): the buttons, starting a login, coming back, token mode's code.
    path === '/auth/providers' ||
    // Email login (docs/auth/passwordless.md): asking for a code, and logging in with it.
    path === '/auth/email-login' ||
    path === '/auth/email-login/verify' ||
    // Two-factor (docs/auth/two-factor.md): the second step of a login, with its ticket.
    path === '/auth/two-factor/verify' ||
    // Passkeys (docs/auth/passwordless.md): logging in with one.
    path === '/auth/passkeys/login/options' ||
    path === '/auth/passkeys/login' ||
    path.startsWith('/auth/providers/') ||
    // The login server (docs/auth/login-server.md): its endpoints check their own codes and tokens, or send to the login
    // page.
    path === OPENID_CONFIGURATION ||
    (LOGIN_SERVER_PATHS as readonly string[]).includes(path) ||
    // External mode: the login server's notice that a session ended, checked by its signature.
    path === BACKCHANNEL_LOGOUT ||
    (SOCIAL_PATHS.open as readonly string[]).includes(path) ||
    SOCIAL_PATHS.openPrefixes.some((prefix) => path.startsWith(prefix))
  );
}

/** Our endpoints a plugin may guard (captcha), by the Better Auth endpoint each stands for. */
const GUARDED_BY_PLUGINS: Record<string, string> = {
  '/auth/signup': '/auth/sign-up/email',
  '/auth/login': '/auth/sign-in/email',
  '/auth/forgot-password': '/auth/request-password-reset',
  '/auth/reset-password': '/auth/reset-password',
  '/auth/email-login': '/auth/email-otp/send-verification-otp',
  '/auth/email-login/verify': '/auth/sign-in/email-otp',
};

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
  const plugins = projectPlugins(options.plugins ?? []);
  const isPluginPath = pluginPaths(plugins);
  return {
    name: 'auth',
    // A plugin's endpoints check the session themselves.
    isOpen: (path) => isAuthOpenPath(path) || isPluginPath(path),
    // Logging in again must work with a token that was refused.
    allowsRefusedToken: (path) => path.startsWith('/auth/'),

    setup(backend) {
      const { config, db, sessionEvents } = backend;
      const external = config.auth.external ? new ExternalAuth(db, config.auth.external) : null;
      const service = external ? null : new AuthService(db, config, plugins);
      if (external && plugins.length > 0) {
        backend.log("auth({ plugins }): off in external mode, the login server has the accounts");
      }
      backend.sessions = external ?? service!;
      backend.auth = service;
      backend.external = external;
      service?.onLogout((key) => sessionEvents.logout(key));
      service?.onUserDelete((userId) => sessionEvents.userDelete(userId));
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
        app.use('/auth/*', async (c, next) => {
          if (c.req.path !== '/auth/me' && c.req.path !== '/auth/config' && c.req.path !== BACKCHANNEL_LOGOUT) {
            throw ApiError.notFound('Not found: the login server has the accounts (docs/auth/external-auth.md)');
          }
          await next();
        });
      }
    },

    guard({ app, config }) {
      // Roles that require two-factor (docs/auth/two-factor.md): a session of such a user that hasn't passed a second step
      // only reaches what gets it there.
      const requiredRoles = config.auth.twoFactor?.requiredRoles ?? [];
      if (requiredRoles.length === 0) return;
      app.use('*', async (c, next) => {
        const user = c.get('user');
        if (
          user &&
          !c.get('twoFactorPassed') &&
          user.roles.some((role) => requiredRoles.includes(role)) &&
          !(TWO_FACTOR_PENDING_PATHS.has(c.req.path) && (c.req.path !== '/auth/me' || c.req.method === 'GET'))
        ) {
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

    routes: (backend) => authFeatureRoutes(backend, plugins, isPluginPath),

    async start({ auth, external, config, log }) {
      // External mode (docs/auth/external-auth.md): no start without the login server's keys.
      if (external) {
        await external.start();
        log(`auth = external, issuer ${external.issuer}`);
      }
      await auth?.checkTables();
      // The login server (docs/auth/login-server.md): its signing key before the first token.
      if (auth && config.auth.loginServer) {
        await auth.startLoginServer();
        log(`login server = on, issuer ${config.backendUrl}/auth`);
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

function authFeatureRoutes(
  backend: FeatureContext,
  plugins: readonly BetterAuthPlugin[],
  isPluginPath: (path: string) => boolean,
): void {
  const { app, config, external } = backend;
  const auth = backend.auth ?? null;
  if (external) {
    app.get('/auth/config', (c) => c.json(external.frontendConfig));
    app.get('/auth/me', (c) => c.json(requireUser(c)));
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
  // Better Auth's own endpoints for login providers (docs/auth/social-login.md), the login server and the project's plugins,
  // and only these.
  const passed = new Set<string>([
    ...SOCIAL_PATHS.open,
    ...SOCIAL_PATHS.user,
    ...(config.auth.loginServer ? LOGIN_SERVER_PATHS : []),
  ]);
  const isPassed = (path: string) =>
    passed.has(path) || isPluginPath(path) || SOCIAL_PATHS.openPrefixes.some((prefix) => path.startsWith(prefix));
  // Another site's page can't log a visitor into its own account, or act for a logged-in user. Better Auth checks the
  // endpoints it answers itself.
  const allowed = new Set([config.appUrl, config.backendUrl, ...config.cors.origins].map((url) => new URL(url).origin));
  app.use('/auth/*', async (c, next) => {
    if (c.req.method !== 'GET' && !isPassed(c.req.path) && !fromAllowedOrigin(c, allowed)) {
      throw new ApiError(403, 'forbidden', 'Origin not allowed: another site called (cors-origins lists your other frontends)');
    }
    await next();
  });
  // The request's headers for Better Auth, with the browser's address, for its limits: found here, whatever the browser
  // sent in that header.
  const headersOf = (c: Context) => {
    const headers = new Headers(c.req.raw.headers);
    headers.delete(CLIENT_ADDRESS_HEADER);
    const address = clientAddress(c, config.clientAddressHeader);
    if (address) headers.set(CLIENT_ADDRESS_HEADER, address);
    return headers;
  };
  // A plugin that stops requests before Better Auth's endpoints (captcha) does so before ours, which don't go through them.
  const guards = plugins.filter((plugin) => plugin.onRequest);
  if (guards.length > 0) {
    app.use('/auth/*', async (c, next) => {
      const path = c.req.method === 'POST' ? GUARDED_BY_PLUGINS[c.req.path] : undefined;
      if (path) {
        const request = new Request(`${config.backendUrl}${path}`, { method: 'POST', headers: headersOf(c) });
        const context = (await auth.betterAuth.$context) as unknown as AuthContext;
        for (const plugin of guards) {
          const answer = await plugin.onRequest!(request, context);
          if (answer && 'response' in answer) {
            throw refusal(answer.response.status, await answer.response.json().catch(() => null));
          }
        }
      }
      await next();
    });
  }
  app.get('/auth/config', (c) => c.json({ mode: 'default' as const }));
  authRoutes(app, auth, config);
  // The login server's discovery document (docs/auth/login-server.md): Better Auth's, which it doesn't serve itself.
  if (config.auth.loginServer) {
    app.get(OPENID_CONFIGURATION, async (c) => c.json(await auth.betterAuth.api.getOpenIdConfig()));
    // The apps of other companies the user allowed on the consent page, and taking that back.
    app.get('/auth/consents', async (c) => c.json(await auth.consents(requireUser(c).id)));
    app.delete('/auth/consents/:clientId', async (c) => {
      await auth.withdrawConsent(requireUser(c).id, c.req.param('clientId'));
      return c.body(null, 204);
    });
  }
  const loginServerPaths = new Set<string>(LOGIN_SERVER_PATHS);
  app.on(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], '/auth/*', async (c, next) => {
    if (!isPassed(c.req.path)) {
      return next();
    }
    // The session cookie set by /auth/login holds the raw token, which Better Auth reads only as a Bearer token. Not on
    // the login server's endpoints for apps: their Bearer token is the app's.
    const token = readToken(c, config.auth.cookieName);
    const headers = headersOf(c);
    const usesSession = !loginServerPaths.has(c.req.path) || LOGIN_SERVER_SESSION.has(c.req.path);
    if (token && usesSession && !c.req.header('Authorization')) headers.set('Authorization', `Bearer ${token}`);
    // Read here, within the limit: Better Auth has none.
    const { url, method, signal } = c.req.raw;
    const body =
      method === 'GET' || method === 'HEAD' ? null : ((await c.req.bytes()) as Uint8Array<ArrayBuffer>);
    const response = await auth.betterAuth.handler(new Request(url, { method, headers, body, signal }));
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
