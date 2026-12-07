import { Hono } from 'hono';

import { adminRoutes } from './admin/routes.ts';
import { authRoutes } from './auth/routes.ts';
import { LOGIN_SERVER_PATHS, SOCIAL_PATHS } from './auth/better-auth.ts';
import { ExternalAuth } from './auth/external.ts';
import { AuthService } from './auth/service.ts';
import type { Sessions } from './auth/sessions.ts';
import { hasBearer, readToken } from './auth/tokens.ts';
import type { UnobaseConfig } from './config.ts';
import { requireUser, type UnobaseEnv } from './context.ts';
import { cors, openCors } from './cors.ts';
import type { Db } from './db.ts';
import { ApiError, createErrorHandler, errorBody } from './errors.ts';
import { loadProjectSpec } from './openapi/project.ts';
import { fixedSpec, openApiRoutes, specFile } from './openapi/routes.ts';
import { RealtimeHub } from './realtime/hub.ts';
import { LiveHub } from './realtime/live.ts';
import { realtimeRoutes } from './realtime/routes.ts';
import { FunctionRegistry } from './rpc/registry.ts';
import { rpcRoutes } from './rpc/routes.ts';
import { storageRoutes } from './storage/routes.ts';
import type { FileStore } from './storage/store.ts';

export interface AppOptions {
  config: UnobaseConfig;
  db: Db;
  store: FileStore;
  /** Public files (docs/storage.md). */
  publicStore: FileStore;
}

export interface UnobaseApp {
  app: Hono<UnobaseEnv>;
  /** Default mode's accounts and sessions; null in external mode. */
  auth: AuthService | null;
  /** External mode (docs/external-auth.md): `start()` reads the login server's keys. Null in default mode. */
  external: ExternalAuth | null;
  /** Finds a token's session, in either mode. */
  sessions: Sessions;
  functions: FunctionRegistry;
  /** Realtime events (docs/realtime.md); `start()` starts and stops it with the server. */
  realtime: RealtimeHub;
  /** Live channels over WebSocket (docs/realtime.md); `start()` attaches it to the HTTP server. */
  live: LiveHub;
}

/** What a session that must still pass two-factor can reach (docs/two-factor.md, "Requiring it"). */
const TWO_FACTOR_PENDING_PATHS = new Set([
  '/auth/me',
  '/auth/logout',
  '/auth/providers',
  '/auth/two-factor/setup',
  '/auth/two-factor/enable',
  '/auth/two-factor/verify',
]);

/** The login server's discovery document (docs/login-server.md): its issuer is the backend's URL + `/auth`. */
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

/** External mode (docs/external-auth.md): where the login server says a session ended (back-channel logout). */
const BACKCHANNEL_LOGOUT = '/auth/backchannel-logout';

/**
 * Paths open without a session. Everything else, including the
 * project's own routes, requires a logged-in user: 401 otherwise.
 */
export function isOpenPath(path: string): boolean {
  return (
    // Public files (docs/storage.md), when local storage has no web address of its own.
    path.startsWith('/storage/public/') ||
    path === '/auth/signup' ||
    path === '/auth/login' ||
    path === '/auth/logout' ||
    // How the frontend logs in: default mode, or the login server of external mode (docs/external-auth.md).
    path === '/auth/config' ||
    // Opened from the links in emails, maybe on another device (docs/authentication.md).
    path === '/auth/verify-email' ||
    path === '/auth/forgot-password' ||
    path === '/auth/reset-password' ||
    // Login providers (docs/social-login.md): the buttons, starting a login, coming back, token mode's code.
    path === '/auth/providers' ||
    // Email login (docs/passwordless.md): asking for a code, and logging in with it.
    path === '/auth/email-login' ||
    path === '/auth/email-login/verify' ||
    // Two-factor (docs/two-factor.md): the second step of a login, with its ticket.
    path === '/auth/two-factor/verify' ||
    // Passkeys (docs/passwordless.md): logging in with one.
    path === '/auth/passkeys/login/options' ||
    path === '/auth/passkeys/login' ||
    path.startsWith('/auth/providers/') ||
    // The login server (docs/login-server.md): its endpoints check their own codes and tokens, or send to the login
    // page.
    path === OPENID_CONFIGURATION ||
    (LOGIN_SERVER_PATHS as readonly string[]).includes(path) ||
    // External mode: the login server's notice that a session ended, checked by its signature.
    path === BACKCHANNEL_LOGOUT ||
    (SOCIAL_PATHS.open as readonly string[]).includes(path) ||
    SOCIAL_PATHS.openPrefixes.some((prefix) => path.startsWith(prefix)) ||
    path === '/rpc' ||
    path.startsWith('/rpc/') ||
    path === '/actuator/health' ||
    // Dev mode only (docs/openapi.md); open so that outside dev mode it answers 404 to everyone.
    path === '/openapi.json' ||
    path === '/docs' ||
    // Dev mode only, from this machine (docs/admin.md): no login of its own yet.
    path === '/admin' ||
    path.startsWith('/admin/') ||
    path.startsWith('/actuator/health/')
  );
}

/**
 * The HTTP app: health, auth, RPC, storage and realtime (framework/spec/openapi.yaml).
 * Add the project's own routes to `app` afterwards; they require login unless their path is open.
 */
export function createApp({ config, db, store, publicStore }: AppOptions): UnobaseApp {
  // The project's own spec (docs/openapi.md): refuse to start when it breaks a rule, in both modes.
  loadProjectSpec(config.api.location, fixedSpec());
  const app = new Hono<UnobaseEnv>();
  const external = config.auth.external ? new ExternalAuth(db, config.auth.external) : null;
  const auth = external ? null : new AuthService(db, config);
  const sessions: Sessions = external ?? auth!;
  // Dev: pick up new and changed functions after a migrate. Prod: read once, a deploy restarts the backend.
  const functions = new FunctionRegistry(db, { checkIntervalMs: config.devMode ? 1000 : null });
  const realtime = new RealtimeHub(db, { retentionHours: config.realtime.retentionHours });
  const live = new LiveHub(db, sessions, config.auth.cookieName);
  auth?.onLogout((key) => {
    realtime.closeSession(key);
    live.closeSession(key);
  });
  // A session of the login server ended (back-channel logout, on any instance): its streams and sockets close now.
  external?.onSessionsEnded(() => {
    realtime.recheckAll();
    void live.recheckAll();
  });

  live.allowOrigins(config.cors.origins);

  app.onError(createErrorHandler(config.devMode));
  app.notFound((c) => errorBody(c, 404, 'not_found', 'Not found'));

  // The login server's endpoints for apps on other origins (docs/login-server.md).
  if (config.auth.loginServer) {
    app.use('*', openCors(LOGIN_SERVER_CORS));
  }
  // Frontends on another origin (docs/deployment.md): before the login check, which preflight requests can't pass.
  if (config.cors.origins.length > 0) {
    app.use('*', cors(config.cors.origins));
  }

  // External mode: the login server has the accounts, so the auth endpoints but these are not served (404).
  if (external) {
    app.use('/auth/*', async (c, next) => {
      if (c.req.path !== '/auth/me' && c.req.path !== '/auth/config' && c.req.path !== BACKCHANNEL_LOGOUT) {
        throw ApiError.notFound('Not found: the login server has the accounts (docs/external-auth.md)');
      }
      await next();
    });
  }

  // Who is calling: the user of the session token (header or cookie) or access token (external mode), or null.
  app.use('*', async (c, next) => {
    const session = await sessions.session(readToken(c, config.auth.cookieName));
    // A Bearer token the backend refuses (expired, invalid, of a session that ended: docs/authentication.md) is a 401,
    // not an anonymous call, so the client knows it was logged out. Not on /auth/*, where logging in again must work,
    // nor on public files; nor for a stale cookie, which browsers keep sending: that one stays anonymous.
    if (!session && hasBearer(c) && !c.req.path.startsWith('/auth/') && !c.req.path.startsWith('/storage/public/')) {
      throw ApiError.refusedToken();
    }
    c.set('user', session?.user ?? null);
    c.set('twoFactorPassed', session?.twoFactor ?? false);
    c.set('tokenRoles', session?.tokenRoles ?? null);
    await next();
  });

  // Access rule: login required, except on open paths.
  app.use('*', async (c, next) => {
    if (!c.get('user') && !isOpenPath(c.req.path)) {
      throw ApiError.unauthorized();
    }
    await next();
  });

  // Roles that require two-factor (docs/two-factor.md): a session of such a user that hasn't passed a second step only
  // reaches what gets it there.
  const requiredRoles = config.auth.twoFactor?.requiredRoles ?? [];
  if (requiredRoles.length > 0) {
    app.use('*', async (c, next) => {
      const user = c.get('user');
      if (
        user &&
        !c.get('twoFactorPassed') &&
        user.roles.some((role) => requiredRoles.includes(role)) &&
        !TWO_FACTOR_PENDING_PATHS.has(c.req.path)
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
  }

  // Spring Boot Actuator's path and body, which deployment tools know.
  app.get('/actuator/health', async (c) => {
    try {
      await db.sql`SELECT 1`;
      return c.json({ status: 'UP' });
    } catch {
      return c.json({ status: 'DOWN' }, 503);
    }
  });

  if (external) {
    app.get('/auth/config', (c) => c.json(external.frontendConfig));
    app.get('/auth/me', (c) => c.json(requireUser(c)));
    app.post(BACKCHANNEL_LOGOUT, async (c) => {
      const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
      await external.backchannelLogout(form['logout_token']);
      c.header('Cache-Control', 'no-store');
      return c.body(null, 200);
    });
  } else {
    app.get('/auth/config', (c) => c.json({ mode: 'default' as const }));
    authRoutes(app, auth!, config);
  }
  // The login server's discovery document (docs/login-server.md): Better Auth's, which it doesn't serve itself.
  if (auth && config.auth.loginServer) {
    app.get(OPENID_CONFIGURATION, async (c) => c.json(await auth.betterAuth.api.getOpenIdConfig()));
    // The apps of other companies the user allowed on the consent page, and taking that back.
    app.get('/auth/consents', async (c) => c.json(await auth.consents(requireUser(c).id)));
    app.delete('/auth/consents/:clientId', async (c) => {
      await auth.withdrawConsent(requireUser(c).id, c.req.param('clientId'));
      return c.body(null, 204);
    });
  }
  // Better Auth's own endpoints for login providers (docs/social-login.md) and the login server, and only these.
  const passed = new Set<string>([
    ...SOCIAL_PATHS.open,
    ...SOCIAL_PATHS.user,
    ...(config.auth.loginServer ? LOGIN_SERVER_PATHS : []),
  ]);
  const loginServerPaths = new Set<string>(LOGIN_SERVER_PATHS);
  app.on(['GET', 'POST'], '/auth/*', async (c, next) => {
    if (!auth) return next();
    if (!passed.has(c.req.path) && !SOCIAL_PATHS.openPrefixes.some((prefix) => c.req.path.startsWith(prefix))) {
      return next();
    }
    // The session cookie set by /auth/login holds the raw token, which Better Auth reads only as a Bearer token. Not on
    // the login server's endpoints for apps: their Bearer token is the app's.
    const token = readToken(c, config.auth.cookieName);
    let request = c.req.raw;
    const usesSession = !loginServerPaths.has(c.req.path) || LOGIN_SERVER_SESSION.has(c.req.path);
    if (token && usesSession && !c.req.header('Authorization')) {
      const headers = new Headers(request.headers);
      headers.set('Authorization', `Bearer ${token}`);
      request = new Request(request, { headers });
    }
    const response = await auth!.betterAuth.handler(request);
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
  rpcRoutes(app, functions, db);
  storageRoutes(app, db, { store, publicStore, limits: config.storage });
  realtimeRoutes(app, { db, sessions, hub: realtime, config });
  if (config.devMode) {
    openApiRoutes(app, db, functions, config.api.location);
    adminRoutes(app, { db, project: config.db.name, page: () => specFile('admin.html') });
  }

  return { app, auth, external, sessions, functions, realtime, live };
}
