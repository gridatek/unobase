import { Hono } from 'hono';

import { authRoutes } from './auth/routes.ts';
import { AuthService } from './auth/service.ts';
import { readToken } from './auth/tokens.ts';
import type { UnobaseConfig } from './config.ts';
import type { UnobaseEnv } from './context.ts';
import { cors } from './cors.ts';
import type { Db } from './db.ts';
import { ApiError, createErrorHandler, errorBody } from './errors.ts';
import { loadProjectSpec } from './openapi/project.ts';
import { fixedSpec, openApiRoutes } from './openapi/routes.ts';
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
  auth: AuthService;
  functions: FunctionRegistry;
  /** Realtime events (docs/realtime.md); `start()` starts and stops it with the server. */
  realtime: RealtimeHub;
  /** Live channels over WebSocket (docs/realtime.md); `start()` attaches it to the HTTP server. */
  live: LiveHub;
}

/**
 * Paths open without a session (the Java backend's default security rules). Everything else, including the
 * project's own routes, requires a logged-in user: 401 otherwise.
 */
export function isOpenPath(path: string): boolean {
  return (
    // Public files (docs/storage.md), when local storage has no web address of its own.
    path.startsWith('/storage/public/') ||
    path === '/auth/signup' ||
    path === '/auth/login' ||
    path === '/auth/logout' ||
    // Opened from the links in emails, maybe on another device (docs/authentication.md).
    path === '/auth/verify-email' ||
    path === '/auth/forgot-password' ||
    path === '/auth/reset-password' ||
    path === '/rpc' ||
    path.startsWith('/rpc/') ||
    path === '/actuator/health' ||
    // Dev mode only (docs/openapi.md); open so that outside dev mode it answers 404 to everyone, like the Java backend.
    path === '/openapi.json' ||
    path === '/docs' ||
    path.startsWith('/actuator/health/')
  );
}

/**
 * The HTTP app: health, auth, RPC, storage and realtime, with the same paths, status codes and JSON as the Java backend.
 * Add the project's own routes to `app` afterwards; they require login unless their path is open.
 */
export function createApp({ config, db, store, publicStore }: AppOptions): UnobaseApp {
  // The project's own spec (docs/openapi.md): refuse to start when it breaks a rule, in both modes.
  loadProjectSpec(config.api.location, fixedSpec());
  const app = new Hono<UnobaseEnv>();
  const auth = new AuthService(db, config.auth, config.appUrl);
  // Dev: pick up new and changed functions after a migrate. Prod: read once, a deploy restarts the backend.
  const functions = new FunctionRegistry(db, { checkIntervalMs: config.devMode ? 1000 : null });
  const realtime = new RealtimeHub(db, { retentionHours: config.realtime.retentionHours });
  const live = new LiveHub(db, auth, config.auth.cookieName);
  auth.onLogout((tokenHash) => {
    realtime.closeSession(tokenHash);
    live.closeSession(tokenHash);
  });

  live.allowOrigins(config.cors.origins);

  app.onError(createErrorHandler(config.devMode));
  app.notFound((c) => errorBody(c, 404, 'not_found', 'Not found'));

  // Frontends on another origin (docs/deployment.md): before the login check, which preflight requests can't pass.
  if (config.cors.origins.length > 0) {
    app.use('*', cors(config.cors.origins));
  }

  // Who is calling: the user of the session token (header or cookie), or null.
  app.use('*', async (c, next) => {
    c.set('user', await auth.findSession(readToken(c, config.auth.cookieName)));
    await next();
  });

  // Access rule: login required, except on open paths.
  app.use('*', async (c, next) => {
    if (!c.get('user') && !isOpenPath(c.req.path)) {
      throw ApiError.unauthorized();
    }
    await next();
  });

  // Same path and body as the Java backend (Spring Boot Actuator).
  app.get('/actuator/health', async (c) => {
    try {
      await db.sql`SELECT 1`;
      return c.json({ status: 'UP' });
    } catch {
      return c.json({ status: 'DOWN' }, 503);
    }
  });

  authRoutes(app, auth, config.auth);
  rpcRoutes(app, functions, db);
  storageRoutes(app, db, { store, publicStore, limits: config.storage });
  realtimeRoutes(app, { db, auth, hub: realtime, config });
  if (config.devMode) {
    openApiRoutes(app, db, functions, config.api.location);
  }

  return { app, auth, functions, realtime, live };
}
