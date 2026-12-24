/** Native Hono integration. Install before application routes. */
import type { UnobaseOptions, UnobaseRequestContext, Unobase } from '@unobase/core';
import * as core from '@unobase/core/internal';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context, ErrorHandler, Hono, MiddlewareHandler, NotFoundHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

declare module 'hono' {
  interface ContextVariableMap {
    /** Who is calling, set by {@link mountUnobase}. */
    unobase: UnobaseRequestContext;
  }
}

/**
 * The middleware, first in the app: the framework's routes (`/api/auth`, `/api/rpc`, `/api/storage`…) answer here; for the
 * project's routes it puts who is calling on the context (`c.var.unobase.requireUser()`) and the CORS headers on the response.
 */
function middleware(backend: Unobase): MiddlewareHandler {
  return async (c, next) => {
    const handled = await backend.handle(c.req.raw, { remoteAddress: remoteAddress(c) });
    if (handled.response) return handled.response;
    c.set('unobase', core.requestContext(backend.db, handled.state));
    for (const [name, value] of handled.headers) c.header(name, value, { append: true });
    await next();
    return undefined;
  };
}

/**
 * `app.onError(unobaseErrorHandler(unobase))`: the project's errors as the framework's JSON, `{error, message}`. An
 * `ApiError` keeps its status, a PostgreSQL error is mapped as in `/api/rpc` (a constraint: 409 `conflict`), a bug is a
 * 500 `internal_error`, logged, its message only in dev mode.
 */
export function unobaseErrorHandler(backend: Unobase): ErrorHandler {
  return (error, c) => {
    const { status, body } = core.errorJson(error, backend.config.devMode);
    return c.json(body, status as ContentfulStatusCode);
  };
}

/** `app.notFound(unobaseNotFoundHandler())`: an unknown path answers 404 `{"error": "not_found"}`, as the framework's. */
export function unobaseNotFoundHandler(): NotFoundHandler {
  return (c) => c.json(core.NOT_FOUND_BODY, 404);
}

function routesOf(app: Hono): core.RouteInfo[] {
  // Hono doesn't distinguish app.use from app.all on wildcard paths.
  return app.routes.map(({ method, path }) =>
    method === 'ALL' && path.includes('*') ? { method, path, middleware: true } : { method, path },
  );
}

/**
 * Routes run in the order they are added: one added before Unobase's middleware would run without it, without the
 * access rule. Middleware may come first.
 */
function refuseRoutesBefore(app: Hono): void {
  const before = routesOf(app).filter((route) => !route.middleware);
  if (before.length === 0) return;
  throw new Error(
    'Unobase: `await mountUnobase(app, options)` must come before the routes, with its `await`. Added before it:\n' +
      before.map(({ method, path }) => `  ${method} ${path}`).join('\n'),
  );
}

/** Install before the project's routes, then await runtime.start(server) before listening. */
export async function mountUnobase(app: Hono, options: UnobaseOptions = {}): Promise<Unobase> {
  refuseRoutesBefore(app);
  return core.mountRuntime(
    options,
    (backend) => {
      // Again once the backend exists: routes added meanwhile, without the await.
      refuseRoutesBefore(app);
      app.use(middleware(backend));
    },
    () => routesOf(app),
  );
}

/** Role check for a Hono route or sub-app. */
export function roleGuard(role: string): MiddlewareHandler {
  return async (c, next) => {
    try {
      c.var.unobase.requireRole(role);
    } catch (error) {
      if (!(error instanceof core.ApiError)) throw error;
      return c.json({ error: error.code, message: error.message }, error.status as ContentfulStatusCode);
    }
    await next();
    return undefined;
  };
}

function remoteAddress(c: Context): string | undefined {
  try {
    return getConnInfo(c).remote.address;
  } catch {
    return undefined;
  }
}
