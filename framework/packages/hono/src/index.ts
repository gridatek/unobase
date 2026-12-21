/** Native Hono integration. Install before application routes. */
import type { UnobaseOptions, UnobaseRequestContext, Unobase } from '@unobase/core';
import * as core from '@unobase/core/internal';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context, ErrorHandler, Hono, MiddlewareHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

declare module 'hono' {
  interface ContextVariableMap {
    /** Who is calling, set by {@link mountUnobase}. */
    unobase: UnobaseRequestContext;
  }
}

/**
 * The middleware, first in the app: the framework's routes (`/auth`, `/rpc`, `/storage`…) answer here; for the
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

/** Optional for applications that want the same JSON errors as Unobase routes. */
export function unobaseErrorHandler(backend: Unobase): ErrorHandler {
  return (error, c) => {
    const { status, body } = core.errorJson(error, backend.config.devMode);
    return c.json(body, status as ContentfulStatusCode);
  };
}

function routesOf(app: Hono): core.RouteInfo[] {
  // Hono doesn't distinguish app.use from app.all on wildcard paths.
  return app.routes.map(({ method, path }) =>
    method === 'ALL' && path.includes('*') ? { method, path, middleware: true } : { method, path },
  );
}

/** Install before the project's routes, then await runtime.start(server) before listening. */
export function mountUnobase(app: Hono, options: UnobaseOptions = {}) {
  return core.mountRuntime(options, (backend) => app.use(middleware(backend)), () => routesOf(app));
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
